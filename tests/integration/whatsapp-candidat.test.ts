// Envoi WhatsApp depuis la fiche candidat (COM2-02 RG-11) sur une vraie base PostgreSQL ; API Meta simulée.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { baseDisponible, configurerEnvironnementTest, reinitialiserBase } from './aide';

configurerEnvironnementTest();
process.env.WHATSAPP_APP_SECRET = 'secret-application-meta-test';
process.env.WHATSAPP_ACCESS_TOKEN = 'jeton-test';
process.env.WHATSAPP_PHONE_NUMBER_ID = 'PNID';
vi.spyOn(console, 'info').mockImplementation(() => {});

const envois: Record<string, unknown>[] = [];
let echecMeta = false;
let compteur = 0;
vi.stubGlobal(
  'fetch',
  vi.fn(async (_url: string, init?: { body?: string }) => {
    if (echecMeta) return new Response(JSON.stringify({ error: { code: 131026, message: 'Undeliverable' } }), { status: 400 });
    envois.push(JSON.parse(init!.body!));
    return new Response(JSON.stringify({ messages: [{ id: `wamid.CAND${++compteur}` }] }), { status: 200 });
  }),
);

describe.skipIf(!baseDisponible)('WhatsApp, envoi au candidat (intégration)', async () => {
  const { and, eq } = await import('drizzle-orm');
  const { getDb, schema } = await import('@/lib/db');
  const geo = await import('@/lib/geo/service');
  const collab = await import('@/lib/collaborateurs/service');
  const svc = await import('@/lib/candidats/service');
  const fiche = await import('@/lib/candidats/fiche');
  const rec = await import('@/lib/whatsapp/reception');
  const { etatEnvoi, statutsMessages } = await import('@/lib/whatsapp/envoi');
  const { rendreMessage } = await import('@/lib/modeles/variables');
  const { brouillonCandidatVide } = await import('@/lib/candidats/domaine');

  type R = 'referent' | 'direction';
  let dir: { id: string; nom: string; roles: R[]; ip: null };
  let sansRec: typeof dir;
  let douala: number;
  const NUMERO = '+237690000201';

  const inscrire = async (telephone: string, prenom: string) =>
    (
      await svc.inscrireCandidat(
        { ...brouillonCandidatVide(), nom: 'Mballa', prenom, telephone, villeId: douala, quartierAutre: 'Centre', zonesTouteVille: true, metiers: ['Ménagère'], typesContrat: ['CDI'], niveauEtudes: 'BEPC / CAP', disponibilite: 'immediate' as const, consentementTraitement: true, consentementContact: true, consentementMajorite: true },
        'motdepasse-1',
        { ip: null },
      )
    ).candidatId;
  const recevoir = async (from: string, id: string, body: string, le: Date) => {
    await rec.enregistrerWebhook({ object: 'whatsapp_business_account', entry: [{ id: 'WABA', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', contacts: [{ profile: { name: 'Josiane' }, wa_id: from }], messages: [{ from, id, timestamp: String(Math.floor(le.getTime() / 1000)), type: 'text', text: { body } }] } }] }] });
    await rec.traiterWebhooksEnAttente(50, le);
  };
  const conv = async (numero: string) => (await getDb().select().from(schema.conversation).where(eq(schema.conversation.numero, numero)))[0];
  const messages = async (id: number) => getDb().select().from(schema.messageWhatsapp).where(eq(schema.messageWhatsapp.conversationId, id)).orderBy(schema.messageWhatsapp.id);
  const journal = async (id: number) => getDb().select().from(schema.journalAudit).where(and(eq(schema.journalAudit.action, 'candidat.whatsapp_envoye'), eq(schema.journalAudit.objetId, String(id)))).orderBy(schema.journalAudit.id);
  const bienvenue = async (id: number) => {
    const [c] = await getDb().select().from(schema.candidat).where(eq(schema.candidat.id, id));
    const m = (await fiche.listerModelesCandidat()).find((x) => x.nom === 'Bienvenue candidat')!;
    return rendreMessage(m.texte, await fiche.contexteCandidat(c!, dir));
  };

  let josiane: number;

  beforeAll(async () => {
    await reinitialiserBase();
    await geo.initialiserReferentiel();
    await fiche.initialiserModelesCandidat();
    douala = (await getDb().select().from(schema.ville).where(eq(schema.ville.nom, 'Douala')))[0]!.id;
    const creer = async (nom: string, roles: R[]) => ({ id: (await collab.creerCollaborateur({ nom, email: `${nom.toLowerCase()}@wa-cand.test`, roles }, { id: null })).userId, nom, roles, ip: null });
    dir = await creer('Dir', ['direction']);
    sansRec = await creer('Ben', ['referent']);
    josiane = await inscrire('690000201', 'Josiane');
  }, 120_000);
  beforeEach(() => {
    echecMeta = false;
    envois.length = 0;
  });

  it('hors fenêtre, modèle non approuvé : refus, rien n’est envoyé ni enregistré', async () => {
    await expect(fiche.envoyerWhatsAppCandidat(josiane, 'Bienvenue candidat', await bienvenue(josiane), dir)).rejects.toThrow(/modèle approuvé par Meta/);
    expect(envois).toHaveLength(0);
    expect(await conv(NUMERO)).toBeUndefined();
    expect(await journal(josiane)).toHaveLength(0);
  });

  it('hors fenêtre, modèle approuvé : envoyé tel quel, conversation rattachée au candidat', async () => {
    await getDb()
      .update(schema.modeleMessage)
      .set({ metaNom: 'bienvenue_candidat', metaStatut: 'APPROVED', metaCategorie: 'utility', metaParametres: ['candidat.prenom', 'referent.prenom'] })
      .where(eq(schema.modeleMessage.nom, 'Bienvenue candidat'));
    const texte = await bienvenue(josiane);
    await expect(fiche.envoyerWhatsAppCandidat(josiane, 'Bienvenue candidat', `${texte} PS : à demain`, dir)).rejects.toThrow(/sans modification/);
    expect(envois).toHaveLength(0);

    await fiche.envoyerWhatsAppCandidat(josiane, 'Bienvenue candidat', texte, dir);
    expect(envois[0]).toMatchObject({ to: '237690000201', type: 'template', template: { name: 'bienvenue_candidat', components: [{ parameters: [{ text: 'Josiane' }, { text: 'Dir' }] }] } });
    const c = (await conv(NUMERO))!;
    expect(c).toMatchObject({ candidatId: josiane, dossierId: null, clientId: null });
    expect(await messages(c.id)).toMatchObject([{ sens: 'sortant', texte, modele: 'bienvenue_candidat', auteurId: dir.id, automatique: false }]);
    expect((await journal(josiane))[0]!.details).toMatchObject({ modele: 'Bienvenue candidat', waId: 'wamid.CAND1', modeleMeta: 'bienvenue_candidat' });
  });

  it('la remise effective (statut Meta) est lisible', async () => {
    await rec.appliquerStatut({ genre: 'statut', waId: 'wamid.CAND1', statut: 'echec', horodatage: new Date(), erreur: 'Undeliverable' });
    expect((await statutsMessages(['wamid.CAND1'])).get('wamid.CAND1')).toEqual({ statut: 'echec', erreur: 'Undeliverable' });
  });

  it('modèle promotionnel sans accord : refus', async () => {
    await getDb().update(schema.modeleMessage).set({ metaCategorie: 'marketing' }).where(eq(schema.modeleMessage.nom, 'Bienvenue candidat'));
    await expect(fiche.envoyerWhatsAppCandidat(josiane, 'Bienvenue candidat', await bienvenue(josiane), dir)).rejects.toThrow();
    expect(envois).toHaveLength(0);
  });

  it('le candidat répond : pas de Dossier client, et le texte libre devient possible pendant 24 h', async () => {
    const maintenant = new Date();
    await recevoir('237690000201', 'wamid.IN1', 'Bonjour, je suis disponible', maintenant);
    expect((await conv(NUMERO))!.dossierId).toBeNull();
    expect(await getDb().select().from(schema.dossier)).toHaveLength(0);
    expect((await etatEnvoi(NUMERO, maintenant)).finFenetre).not.toBeNull();
    expect((await etatEnvoi(NUMERO, new Date(maintenant.getTime() + 25 * 3600_000))).finFenetre).toBeNull();
    await fiche.envoyerWhatsAppCandidat(josiane, 'Message libre', 'Merci, à demain 10 h.', dir);
    expect(envois[0]).toMatchObject({ type: 'text', text: { body: 'Merci, à demain 10 h.' } });
  });

  it('lien de réinitialisation : envoyé en clair, conservé masqué', async () => {
    const texte = 'Votre lien : https://nexclean.xyz/candidat/reinitialiser/AbC-123_secret';
    await fiche.envoyerWhatsAppCandidat(josiane, fiche.MODELE_REINITIALISATION, texte, dir);
    expect(JSON.stringify(envois[0])).toContain('AbC-123_secret');
    expect(JSON.stringify(await messages((await conv(NUMERO))!.id))).not.toContain('AbC-123_secret');
    expect(JSON.stringify(await journal(josiane))).not.toContain('AbC-123_secret');
  });

  it('échec Meta : erreur affichée, rien n’est noté « envoyé »', async () => {
    const avant = (await journal(josiane)).length;
    echecMeta = true;
    await expect(fiche.envoyerWhatsAppCandidat(josiane, 'Message libre', 'Test', dir)).rejects.toThrow(/Échec de l’envoi .*131026/);
    expect(await journal(josiane)).toHaveLength(avant);
  });

  it('droits : un référent sans service Recrutement est refusé', async () => {
    await expect(fiche.envoyerWhatsAppCandidat(josiane, 'Message libre', 'Test', sansRec)).rejects.toThrow(/réservé/);
    expect(envois).toHaveLength(0);
  });

  describe('Suivi par le référent recrutement (COM2-01 RG-09, RG-10)', async () => {
    const lec = await import('@/lib/whatsapp/lecture');
    const NUM = '+237690000203';
    let line: number;
    let awa: typeof dir;
    let cyr: typeof dir;
    const recrutement = async (nom: string) => {
      const id = (await collab.creerCollaborateur({ nom, email: `${nom.toLowerCase()}@wa-cand.test`, roles: ['referent'] }, { id: null })).userId;
      await collab.definirAttributs(id, { services: ['REC'], villeIds: [douala], telephone: null, capacite: null, absentDu: null, absentAu: null }, { id: null });
      return { id, nom, roles: ['referent'] as R[], ip: null };
    };
    const le = (h: string) => new Date(`2026-11-12T${h}:00+01:00`); // jeudi ouvré

    beforeAll(async () => {
      awa = await recrutement('Awa');
      cyr = await recrutement('Cyr');
      line = await inscrire('690000203', 'Line');
      await getDb().update(schema.candidat).set({ referentId: awa.id }).where(eq(schema.candidat.id, line));
      await recevoir('237690000203', 'wamid.L1', 'Bonjour, une offre ?', le('09:00'));
    });

    it('visible et comptée pour son référent, pas pour un autre ni sans le service Recrutement', async () => {
      const c = (await conv(NUM))!;
      expect((await lec.lireConversation(c.id, awa))!.candidatNom).toBe('Line Mballa');
      expect((await lec.listerConversations(awa)).map((x) => x.numero)).toEqual([NUM]);
      expect(await lec.compterNonTraitees(awa)).toBe(1);
      expect(await lec.lireConversation(c.id, cyr)).toBeNull();
      expect(await lec.compterNonTraitees(cyr)).toBe(0);
      await getDb().update(schema.candidat).set({ referentId: sansRec.id }).where(eq(schema.candidat.id, line));
      expect(await lec.lireConversation(c.id, sansRec)).toBeNull();
      await getDb().update(schema.candidat).set({ referentId: awa.id }).where(eq(schema.candidat.id, line));
    });

    it('sans réponse : référent du candidat après 2 h ouvrées, Direction après 4 h, une seule fois', async () => {
      const c = (await conv(NUM))!;
      const alertes = async () => (await getDb().select().from(schema.notification).where(eq(schema.notification.lien, `/admin/messagerie/${c.id}`))).map((n) => n.destinataireId);
      await rec.alerterConversationsNonTraitees(le('10:30'));
      expect(await alertes()).toEqual([]);
      await rec.alerterConversationsNonTraitees(le('11:05'));
      await rec.alerterConversationsNonTraitees(le('11:20'));
      expect(await alertes()).toEqual([awa.id]);
      await rec.alerterConversationsNonTraitees(le('13:05'));
      expect((await alertes()).sort()).toEqual([awa.id, dir.id].sort());
    });

    it('répondre au numéro de la conversation la rend traitée ; un numéro étranger est refusé', async () => {
      await expect(fiche.envoyerWhatsAppCandidat(line, 'Message libre', 'Oui', awa, { numero: '+237699999999', maintenant: le('13:10') })).rejects.toThrow(/plus celui du candidat/);
      expect(await fiche.candidatJoignable(line, '+237699999999')).toBeNull();
      expect(await fiche.candidatJoignable(line, NUM)).not.toBeNull();
      await fiche.envoyerWhatsAppCandidat(line, 'Message libre', 'Oui, je vous appelle', awa, { numero: NUM, maintenant: le('13:10') });
      expect(await lec.compterNonTraitees(awa)).toBe(0);
    });
  });

  describe('Nouvelle proposition : le candidat est prévenu (MVP2-03 RG-03)', async () => {
    const dossiers = await import('@/lib/dossiers/service');
    const propositions = await import('@/lib/propositions/service');
    let n = 0;
    const proposer = async (email: string | null) => {
      const r = await dossiers.creerDemande({ type: 'REC', canal: 'site', formulaire: 'test', client: { type: 'entreprise', nom: `Hôtel ${++n}`, contact: 'M. K', whatsapp: `+23769911000${n}` }, villeId: null, villeAutre: 'Douala', quartierId: null, quartierAutre: null, lieu: null, secteur: null, description: null, lignes: [{ intitule: 'Serveur', nombre: 1 }], donnees: { n } });
      await getDb().update(schema.dossier).set({ referentId: dir.id, statut: 'recherche_en_cours' }).where(eq(schema.dossier.id, r.dossierId));
      const [l] = await getDb().select().from(schema.lignePoste).where(eq(schema.lignePoste.dossierId, r.dossierId));
      const [c] = await getDb().insert(schema.candidat).values({ nom: 'Ngo', prenom: 'Rose', telephone: `+23769012000${n}`, email, statut: 'preselectionne', metiers: ['Serveur'] }).returning();
      const { propositionId } = await propositions.creerProposition({ dossierId: r.dossierId, lignePosteId: l!.id, candidatId: c!.id }, dir);
      const traces = async () => (await getDb().select().from(schema.evenementDossier).where(eq(schema.evenementDossier.dossierId, r.dossierId))).map((e) => e.commentaire ?? '');
      return { propositionId, candidatId: c!.id, traces };
    };

    it('aucun envoi possible : raison renvoyée, proposition conservée, rien de noté « envoyé »', async () => {
      const x = await proposer(null);
      expect(await propositions.prevenirCandidat(x.propositionId, dir)).toMatchObject({ whatsapp: { statut: 'manuel', raison: expect.stringMatching(/modèle approuvé/) }, email: 'absent' });
      expect(envois).toHaveLength(0);
      expect((await x.traces()).join()).not.toMatch(/envoyé au candidat/);
      expect((await getDb().select().from(schema.proposition).where(eq(schema.proposition.id, x.propositionId)))[0]!.statut).toBe('en_attente_accord');
    });

    it('modèle approuvé : WhatsApp et e-mail partent, tracés sur le dossier et la fiche', async () => {
      await getDb().update(schema.modeleMessage).set({ metaNom: 'proposition_poste', metaStatut: 'APPROVED', metaCategorie: 'utility', metaParametres: ['candidat.prenom', 'poste.intitule'] }).where(eq(schema.modeleMessage.nom, propositions.MODELE_PROPOSITION_POSTE));
      const x = await proposer('rose@exemple.test');
      expect(await propositions.prevenirCandidat(x.propositionId, dir)).toEqual({ whatsapp: { statut: 'envoye' }, email: 'envoye' });
      expect(envois).toMatchObject([{ type: 'template', template: { name: 'proposition_poste', components: [{ parameters: [{ text: 'Rose' }, { text: 'Serveur' }] }] } }]);
      expect((await x.traces()).filter((t) => /envoyé au candidat/.test(t))).toHaveLength(2);
      expect(await journal(x.candidatId)).toHaveLength(1);
    });

    it('échec Meta : signalé, sans exception', async () => {
      const x = await proposer(null);
      echecMeta = true;
      expect((await propositions.prevenirCandidat(x.propositionId, dir)).whatsapp).toMatchObject({ statut: 'manuel', raison: expect.stringMatching(/131026/) });
    });

    it('droits : refusé à un référent qui ne suit pas le dossier', async () => {
      const x = await proposer(null);
      await expect(propositions.prevenirCandidat(x.propositionId, sansRec)).rejects.toThrow(/Accès refusé/);
    });
  });

  it('effacement des données : la conversation et ses messages disparaissent, pas ceux des autres', async () => {
    const paul = await inscrire('690000202', 'Paul');
    await recevoir('237690000202', 'wamid.IN2', 'Bonjour', new Date());
    const c = (await conv(NUMERO))!;
    await svc.effacerDonneesCandidat({ id: josiane, email: null, prenom: 'Josiane', nom: 'Mballa' }, new Date(), 'demande');
    expect(await conv(NUMERO)).toBeUndefined();
    expect(await messages(c.id)).toHaveLength(0);
    expect((await conv('+237690000202'))!.candidatId).toBe(paul);
  });
});
