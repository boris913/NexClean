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
