// Envoi WhatsApp depuis la fiche dossier et les propositions (COM2-02 RG-11), STOP d'un candidat
// (RG-09) et rappel de rendez-vous au client (COM1-02 RG-02), sur une vraie base ; API Meta simulée.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { baseDisponible, configurerEnvironnementTest, reinitialiserBase } from './aide';

configurerEnvironnementTest();
process.env.WHATSAPP_APP_SECRET = 'secret-application-meta-test';
process.env.WHATSAPP_ACCESS_TOKEN = 'jeton-test';
process.env.WHATSAPP_PHONE_NUMBER_ID = 'PNID';
vi.spyOn(console, 'info').mockImplementation(() => {});

const envois: Record<string, unknown>[] = [];
let compteur = 0;
vi.stubGlobal(
  'fetch',
  vi.fn(async (_url: string, init?: { body?: string }) => {
    envois.push(JSON.parse(init!.body!));
    return new Response(JSON.stringify({ messages: [{ id: `wamid.DOS${++compteur}` }] }), { status: 200 });
  }),
);

describe.skipIf(!baseDisponible)('WhatsApp, envoi au client et rappels (intégration)', async () => {
  const { and, eq, like } = await import('drizzle-orm');
  const { getDb, schema } = await import('@/lib/db');
  const geo = await import('@/lib/geo/service');
  const collab = await import('@/lib/collaborateurs/service');
  const dossiers = await import('@/lib/dossiers/service');
  const propositions = await import('@/lib/propositions/service');
  const rdv = await import('@/lib/rendezvous/service');
  const rec = await import('@/lib/whatsapp/reception');
  const { instantDouala } = await import('@/lib/rendezvous/domaine');
  const { rendreMessage } = await import('@/lib/modeles/variables');
  const { contexteDossier } = await import('@/lib/modeles/service');

  type R = 'referent' | 'direction';
  let dir: { id: string; nom: string; roles: R[]; ip: null };
  let autre: typeof dir;
  let n = 0;

  const demande = async (type: 'NET' | 'REC') => {
    const k = ++n;
    const r = await dossiers.creerDemande({
      type,
      canal: 'telephone',
      source: 'bouche_a_oreille',
      formulaire: 'saisie',
      client: { type: 'entreprise', nom: `Client WA ${k}`, contact: 'M. Kamga', whatsapp: `6930${String(k).padStart(5, '0')}` },
      villeId: null,
      villeAutre: 'Douala',
      quartierId: null,
      quartierAutre: null,
      lieu: null,
      secteur: null,
      description: 'Test',
      ...(type === 'REC' ? { lignes: [{ intitule: 'Serveur', nombre: 1 }] } : {}),
      donnees: { k },
    });
    await getDb().update(schema.dossier).set({ referentId: dir.id, statut: type === 'REC' ? 'recherche_en_cours' : 'attribuee' }).where(eq(schema.dossier.id, r.dossierId));
    return { dossierId: r.dossierId, numero: `+2376930${String(k).padStart(5, '0')}` };
  };
  const ecritRecemment = (numero: string, dossierId: number | null, candidatId: number | null = null) =>
    getDb()
      .insert(schema.conversation)
      .values({ numero, dossierId, candidatId, dernierEntrantLe: new Date() })
      .onConflictDoUpdate({ target: schema.conversation.numero, set: { dernierEntrantLe: new Date() } });
  const historique = async (dossierId: number) => (await getDb().select().from(schema.evenementDossier).where(eq(schema.evenementDossier.dossierId, dossierId))).map((e) => e.commentaire ?? '');
  const approuver = (nom: string, metaNom: string, metaParametres: string[]) => getDb().update(schema.modeleMessage).set({ metaNom, metaStatut: 'APPROVED', metaCategorie: 'utility', metaParametres }).where(eq(schema.modeleMessage.nom, nom));

  beforeAll(async () => {
    await reinitialiserBase();
    await geo.initialiserReferentiel();
    const creer = async (nom: string, roles: R[]) => ({ id: (await collab.creerCollaborateur({ nom, email: `${nom.toLowerCase()}@wa-dos.test`, roles }, { id: null })).userId, nom, roles, ip: null });
    dir = await creer('Dir', ['direction']);
    autre = await creer('Ben', ['referent']);
    await getDb().insert(schema.modeleMessage).values({ nom: 'Confirmation passage', texte: 'Bonjour {{client.contact}}, nous passons demain pour le dossier {{dossier.numero}}.' });
  }, 120_000);
  beforeEach(() => {
    envois.length = 0;
  });

  describe('Fiche dossier', () => {
    it('hors fenêtre : message libre ou modèle non approuvé refusés, rien n’est envoyé', async () => {
      const { dossierId } = await demande('NET');
      await expect(dossiers.envoyerWhatsAppDossier(dossierId, dossiers.MESSAGE_LIBRE, 'Bonjour', dir)).rejects.toThrow(/modèle approuvé par Meta/);
      await expect(dossiers.envoyerWhatsAppDossier(dossierId, 'Confirmation passage', 'Bonjour', dir)).rejects.toThrow(/modèle approuvé par Meta/);
      await expect(dossiers.envoyerWhatsAppDossier(dossierId, 'Inconnu', 'Bonjour', dir)).rejects.toThrow(/Modèle introuvable/);
      expect(envois).toHaveLength(0);
    });

    it('hors fenêtre, modèle approuvé : envoyé tel quel, noté « WhatsApp envoyé » ; modifié : refusé', async () => {
      await approuver('Confirmation passage', 'confirmation_passage', ['client.contact', 'dossier.numero']);
      const { dossierId } = await demande('NET');
      const texte = rendreMessage('Bonjour {{client.contact}}, nous passons demain pour le dossier {{dossier.numero}}.', await contexteDossier(dossierId, dir));
      await expect(dossiers.envoyerWhatsAppDossier(dossierId, 'Confirmation passage', `${texte} Merci`, dir)).rejects.toThrow(/sans modification/);
      await dossiers.envoyerWhatsAppDossier(dossierId, 'Confirmation passage', texte, dir);
      expect(envois).toMatchObject([{ type: 'template', template: { name: 'confirmation_passage', components: [{ parameters: [{ text: 'M. Kamga' }, {}] }] } }]);
      expect((await historique(dossierId)).filter((t) => t.startsWith('WhatsApp envoyé (modèle confirmation_passage)'))).toHaveLength(1);
    });

    it('le client a écrit depuis moins de 24 h : message libre envoyé ; droits revérifiés', async () => {
      const { dossierId, numero } = await demande('NET');
      await ecritRecemment(numero, dossierId);
      await dossiers.envoyerWhatsAppDossier(dossierId, dossiers.MESSAGE_LIBRE, 'Nous arrivons à 10 h.', dir);
      expect(envois).toMatchObject([{ type: 'text', text: { body: 'Nous arrivons à 10 h.' } }]);
      await expect(dossiers.envoyerWhatsAppDossier(dossierId, dossiers.MESSAGE_LIBRE, 'Test', autre)).rejects.toThrow(/Accès refusé/);
    });
  });

  describe('Propositions', () => {
    const proposer = async () => {
      const { dossierId, numero } = await demande('REC');
      const [l] = await getDb().select().from(schema.lignePoste).where(eq(schema.lignePoste.dossierId, dossierId));
      const [c] = await getDb().insert(schema.candidat).values({ nom: 'Ngo', prenom: 'Rose', telephone: `+2376901${String(n).padStart(5, '0')}`, statut: 'preselectionne', metiers: ['Serveur'] }).returning();
      const { propositionId } = await propositions.creerProposition({ dossierId, lignePosteId: l!.id, candidatId: c!.id }, dir);
      return { dossierId, numero, propositionId, candidatId: c!.id, telCandidat: c!.telephone };
    };

    it('au client, avec lien d’accès : seulement dans la fenêtre de 24 h ; lien conservé masqué', async () => {
      const x = await proposer();
      // Accord du candidat déjà donné : le profil peut être transmis.
      await getDb().update(schema.proposition).set({ statut: 'proposee' }).where(eq(schema.proposition.id, x.propositionId));
      const m = await propositions.preparerMessageProposition(x.propositionId, propositions.MODELE_PROFIL_CANDIDAT, dir);
      await expect(propositions.envoyerWhatsAppProposition(x.propositionId, propositions.MODELE_PROFIL_CANDIDAT, m.texte, dir)).rejects.toThrow(/lien d’accès personnel/);
      expect(envois).toHaveLength(0);
      await ecritRecemment(x.numero, x.dossierId);
      await propositions.envoyerWhatsAppProposition(x.propositionId, propositions.MODELE_PROFIL_CANDIDAT, m.texte, dir);
      expect(envois).toMatchObject([{ to: x.numero.slice(1), type: 'text' }]);
      const jeton = m.lien!.url.split('/').at(-1)!;
      expect(JSON.stringify(envois[0])).toContain(jeton);
      expect((await historique(x.dossierId)).join()).not.toContain(jeton);
    });

    it('au candidat, modèle approuvé : envoyé, noté sur le dossier et la fiche candidat', async () => {
      await approuver(propositions.MODELE_CONVOCATION_ENTRETIEN, 'convocation_entretien', ['candidat.prenom']);
      const x = await proposer();
      const m = await propositions.preparerMessageProposition(x.propositionId, propositions.MODELE_CONVOCATION_ENTRETIEN, dir);
      await propositions.envoyerWhatsAppProposition(x.propositionId, propositions.MODELE_CONVOCATION_ENTRETIEN, m.texte, dir);
      expect(envois).toMatchObject([{ to: x.telCandidat!.slice(1), type: 'template', template: { name: 'convocation_entretien' } }]);
      expect((await historique(x.dossierId)).some((t) => t.startsWith('WhatsApp envoyé au candidat : Convocation entretien'))).toBe(true);
      const journal = await getDb().select().from(schema.journalAudit).where(and(eq(schema.journalAudit.action, 'candidat.whatsapp_envoye'), eq(schema.journalAudit.objetId, String(x.candidatId))));
      expect(journal).toHaveLength(1);
      // La conversation du candidat n'ouvre pas de Dossier client.
      expect((await getDb().select().from(schema.conversation).where(eq(schema.conversation.numero, x.telCandidat!)))[0]).toMatchObject({ candidatId: x.candidatId, dossierId: null });
    });
  });

  it('STOP d’un candidat : enregistré, visible sur sa fiche, confirmation envoyée', async () => {
    const [c] = await getDb().insert(schema.candidat).values({ nom: 'Fotso', prenom: 'Léa', telephone: '+237690140001', statut: 'preselectionne', metiers: ['Serveur'] }).returning();
    await getDb().insert(schema.conversation).values({ numero: '+237690140001', candidatId: c!.id });
    const le = new Date();
    await rec.enregistrerWebhook({ object: 'whatsapp_business_account', entry: [{ id: 'WABA', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', contacts: [{ profile: { name: 'Léa' }, wa_id: '237690140001' }], messages: [{ from: '237690140001', id: 'wamid.STOP1', timestamp: String(Math.floor(le.getTime() / 1000)), type: 'text', text: { body: 'STOP' } }] } }] }] });
    await rec.traiterWebhooksEnAttente(50, le);
    expect((await getDb().select().from(schema.consentementWhatsapp).where(eq(schema.consentementWhatsapp.numero, '+237690140001')))[0]?.retireLe).toBeInstanceOf(Date);
    expect(await getDb().select().from(schema.journalAudit).where(and(eq(schema.journalAudit.action, 'candidat.whatsapp_stop'), eq(schema.journalAudit.objetId, String(c!.id))))).toHaveLength(1);
    expect(envois).toMatchObject([{ type: 'text', text: { body: expect.stringMatching(/plus de messages promotionnels/) } }]);
  });

  describe('Rappel de rendez-vous au client (COM1-02 RG-02)', () => {
    const MARDI = instantDouala('2026-11-10', '08:00')!;
    const saisie = (jour: string, heure: string) => ({ type: 'visite_site' as const, jour, heure, dureeMinutes: 60, lieu: 'Akwa', participants: [] });
    const notif = async (id: number, cle: string) => (await getDb().select().from(schema.notification).where(like(schema.notification.cle, `rdv:${id}:${cle}:%`)))[0];

    it('sans modèle approuvé ni fenêtre : rien n’est envoyé, le référent est prévenu', async () => {
      const { dossierId } = await demande('NET');
      const id = await rdv.planifierRendezVous(dossierId, saisie('2026-11-12', '10:00'), dir, MARDI);
      await rdv.rappelerRendezVous(instantDouala('2026-11-11', '18:00')!);
      expect(envois).toHaveLength(0);
      expect((await notif(id, 'veille'))!.texte).toMatch(/n’a pas reçu de rappel WhatsApp .*pensez à le prévenir/);
    });

    it('modèle approuvé : un seul rappel la veille, avec les valeurs du rendez-vous ; rien à 1 h', async () => {
      await getDb().insert(schema.modeleMessage).values({ nom: rdv.NOM_MODELE_RAPPEL_RDV, texte: rdv.MODELE_RAPPEL_RDV, metaNom: 'rappel_rdv', metaStatut: 'APPROVED', metaCategorie: 'utility', metaParametres: ['rendezvous.date', 'rendezvous.lieu'] });
      const { dossierId, numero } = await demande('NET');
      const id = await rdv.planifierRendezVous(dossierId, saisie('2026-11-19', '10:00'), dir, MARDI);
      await rdv.rappelerRendezVous(instantDouala('2026-11-18', '18:00')!);
      await rdv.rappelerRendezVous(instantDouala('2026-11-18', '18:15')!);
      expect(envois).toMatchObject([{ to: numero.slice(1), type: 'template', template: { name: 'rappel_rdv', components: [{ parameters: [{ text: 'jeudi 19 novembre à 10:00' }, { text: 'Akwa' }] }] } }]);
      expect((await notif(id, 'veille'))!.texte).toMatch(/Le client a reçu un rappel sur WhatsApp/);
      expect((await historique(dossierId)).some((t) => t.startsWith('Message automatique WhatsApp (modèle rappel_rdv)'))).toBe(true);
      await rdv.rappelerRendezVous(instantDouala('2026-11-19', '09:00')!);
      expect(envois).toHaveLength(1);
    });

    it('rendez-vous pris le jour même : rappel au client 1 h avant', async () => {
      const { dossierId } = await demande('NET');
      await rdv.planifierRendezVous(dossierId, saisie('2026-11-20', '15:00'), dir, instantDouala('2026-11-20', '09:00')!);
      await rdv.rappelerRendezVous(instantDouala('2026-11-20', '14:00')!);
      expect(envois).toHaveLength(1);
    });

    it('modèle désactivé : plus de rappel au client', async () => {
      await getDb().update(schema.modeleMessage).set({ actif: false }).where(eq(schema.modeleMessage.nom, rdv.NOM_MODELE_RAPPEL_RDV));
      const { dossierId } = await demande('NET');
      await rdv.planifierRendezVous(dossierId, saisie('2026-11-26', '10:00'), dir, MARDI);
      await rdv.rappelerRendezVous(instantDouala('2026-11-25', '18:00')!);
      expect(envois).toHaveLength(0);
    });
  });
});
