// COM2-01 RG-12 : import de l'historique synchronisé au raccordement (coexistence), pour les seuls
// numéros connus, sans effet de bord (ni Dossier, ni réponse, ni événement), puis purge (RG-02).
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { baseDisponible, configurerEnvironnementTest, reinitialiserBase } from './aide';

configurerEnvironnementTest();
vi.spyOn(console, 'info').mockImplementation(() => {});

describe.skipIf(!baseDisponible)('WhatsApp : import de l’historique synchronisé (intégration)', async () => {
  const { count, eq } = await import('drizzle-orm');
  const { getDb, schema } = await import('@/lib/db');
  const reception = await import('@/lib/whatsapp/reception');
  const dossiers = await import('@/lib/dossiers/service');

  const JOUR = 86_400_000;
  const MAINTENANT = new Date();
  const ts = (joursAvant: number, minutes = 0) => String(Math.floor((MAINTENANT.getTime() - joursAvant * JOUR + minutes * 60_000) / 1000));
  const ENTREPRISE = '237696370479';
  const CANDIDAT = '237690100001';
  const CLIENT = '237690100002';
  const CONNU = '237690100003';
  const INCONNU = '237690100004';

  const historique = (threads: object[]) => ({
    object: 'whatsapp_business_account',
    entry: [{ id: 'WABA', changes: [{ field: 'history', value: { messaging_product: 'whatsapp', metadata: { display_phone_number: ENTREPRISE, phone_number_id: 'PNID' }, history: [{ metadata: { phase: 1, chunk_order: 1, progress: 100 }, threads }] } }] }],
  });
  const message = (de: string, id: string, joursAvant: number, texte: string, minutes = 0) => ({ from: de, ...(de === ENTREPRISE ? {} : { from_user_id: `US.${de}` }), id, timestamp: ts(joursAvant, minutes), type: 'text', text: { body: texte }, history_context: { status: 'READ' } });
  const stocker = async (corps: unknown, recuLe = MAINTENANT) =>
    (await getDb().insert(schema.webhookWhatsapp).values({ corps, recuLe, traiteLe: recuLe, essais: 1 }).returning({ id: schema.webhookWhatsapp.id }))[0]!.id;
  const conversationDe = async (numero: string) => (await getDb().select().from(schema.conversation).where(eq(schema.conversation.numero, `+${numero}`)))[0];
  const messagesDe = async (conversationId: number) => getDb().select().from(schema.messageWhatsapp).where(eq(schema.messageWhatsapp.conversationId, conversationId)).orderBy(schema.messageWhatsapp.horodatage);
  const nombre = async (table: typeof schema.dossier | typeof schema.evenementDossier | typeof schema.notification) => (await getDb().select({ n: count() }).from(table))[0]!.n;

  let candidatId: number;
  let clientId: number;
  let dossierId: number;
  let conversationConnue: number;

  beforeAll(async () => {
    await reinitialiserBase();
    const [c] = await getDb().insert(schema.candidat).values({ nom: 'Ngo', prenom: 'Awa', telephone: `+${CANDIDAT}`, whatsapp: `+${CANDIDAT}`, statut: 'a_contacter' }).returning();
    candidatId = c!.id;
    const r = await dossiers.creerDemande({
      type: 'NET',
      canal: 'site',
      formulaire: 'test',
      client: { type: 'particulier', nom: 'Mme Ekane', contact: null, whatsapp: `+${CLIENT}` },
      villeId: null,
      villeAutre: 'Douala',
      quartierId: null,
      quartierAutre: null,
      lieu: null,
      secteur: null,
      description: null,
      lignes: [],
      donnees: {},
    });
    dossierId = r.dossierId;
    clientId = (await getDb().select().from(schema.dossier).where(eq(schema.dossier.id, dossierId)))[0]!.clientId;
    const [conv] = await getDb().insert(schema.conversation).values({ numero: `+${CONNU}`, nomProfil: 'M. Talla', dernierEntrantLe: new Date(MAINTENANT.getTime() - 3600_000) }).returning();
    conversationConnue = conv!.id;
    // Message déjà reçu en direct : présent aussi dans l'historique, il n'est pas doublé.
    await getDb().insert(schema.messageWhatsapp).values({ conversationId: conversationConnue, waId: 'wamid.connu.2', sens: 'entrant', origine: 'client', type: 'text', texte: 'Merci', horodatage: new Date(Number(ts(1)) * 1000) });
  });

  it('importe les fils des numéros connus, ignore les autres, sans ouvrir de dossier ni notifier', async () => {
    const avant = { dossiers: await nombre(schema.dossier), evenements: await nombre(schema.evenementDossier), notifications: await nombre(schema.notification) };
    const id = await stocker(
      historique([
        { id: CANDIDAT, messages: [message(CANDIDAT, 'wamid.cand.1', 20, 'Bonjour, je cherche un poste'), message(ENTREPRISE, 'wamid.cand.2', 20, 'Envoyez votre CV', 5)] },
        { id: CLIENT, messages: [message(CLIENT, 'wamid.cli.1', 3, 'Il me faut un nettoyage'), { from: ENTREPRISE, id: 'wamid.cli.2', timestamp: ts(3, 10), type: 'media_placeholder', history_context: { status: 'DELIVERED' } }] },
        { id: CONNU, messages: [message(CONNU, 'wamid.connu.1', 2, 'Bonsoir'), message(CONNU, 'wamid.connu.2', 1, 'Merci')] },
        { id: INCONNU, messages: [message(INCONNU, 'wamid.perso.1', 5, 'Tu viens ce soir ?')] },
      ]),
    );

    expect(await reception.importerHistorique(MAINTENANT)).toEqual({ webhooks: 1, messages: 5 });

    const cand = await conversationDe(CANDIDAT);
    expect(cand).toMatchObject({ candidatId, clientId: null, dossierId: null });
    expect((await messagesDe(cand!.id)).map((m) => [m.waId, m.sens, m.origine, m.statut, m.texte])).toEqual([
      ['wamid.cand.1', 'entrant', 'client', null, 'Bonjour, je cherche un poste'],
      ['wamid.cand.2', 'sortant', 'application', 'lu', 'Envoyez votre CV'],
    ]);
    expect(cand!.dernierEntrantLe).toEqual(new Date(Number(ts(20)) * 1000));
    expect(cand!.dernierSortantLe).toEqual(new Date(Number(ts(20, 5)) * 1000));

    const cli = await conversationDe(CLIENT);
    expect(cli).toMatchObject({ clientId, candidatId: null, dossierId });
    expect((await messagesDe(cli!.id)).map((m) => [m.waId, m.type, m.statut])).toEqual([
      ['wamid.cli.1', 'text', null],
      ['wamid.cli.2', 'media_placeholder', 'remis'],
    ]);

    const connu = await messagesDe(conversationConnue);
    expect(connu.map((m) => m.waId)).toEqual(['wamid.connu.1', 'wamid.connu.2']);
    // Les dates n'avancent que si l'historique est plus récent.
    expect((await conversationDe(CONNU))!.dernierEntrantLe).toEqual(new Date(MAINTENANT.getTime() - 3600_000));

    expect(await conversationDe(INCONNU)).toBeUndefined();
    expect(await getDb().select().from(schema.messageWhatsapp).where(eq(schema.messageWhatsapp.waId, 'wamid.perso.1'))).toHaveLength(0);

    expect({ dossiers: await nombre(schema.dossier), evenements: await nombre(schema.evenementDossier), notifications: await nombre(schema.notification) }).toEqual(avant);
    expect(await getDb().select().from(schema.messageWhatsapp).where(eq(schema.messageWhatsapp.sens, 'sortant'))).toHaveLength(2); // aucune réponse envoyée

    const [j] = await getDb().select().from(schema.journalAudit).where(eq(schema.journalAudit.action, reception.ACTION_HISTORIQUE_IMPORTE));
    expect(j).toMatchObject({ objetType: 'webhook_whatsapp', objetId: String(id), details: { messages: 5, numerosImportes: 3, numerosIgnores: 1 } });

    // Idempotent : rien de plus au passage suivant.
    expect(await reception.importerHistorique(MAINTENANT)).toEqual({ webhooks: 0, messages: 0 });
  });

  it('la pièce jointe transmise après coup complète le message en attente', async () => {
    await stocker({
      object: 'whatsapp_business_account',
      entry: [{ changes: [{ field: 'history', value: { messaging_product: 'whatsapp', metadata: { display_phone_number: ENTREPRISE }, messages: [{ from: ENTREPRISE, id: 'wamid.cli.2', timestamp: ts(3, 10), type: 'document', document: { id: 'MEDIA9', mime_type: 'application/pdf', filename: 'devis.pdf', caption: 'Votre devis' } }] } }] }],
    });
    expect(await reception.importerHistorique(MAINTENANT)).toEqual({ webhooks: 1, messages: 1 });
    const [m] = await getDb().select().from(schema.messageWhatsapp).where(eq(schema.messageWhatsapp.waId, 'wamid.cli.2'));
    expect(m).toMatchObject({ type: 'document', texte: 'Votre devis', media: { mediaId: 'MEDIA9', mime: 'application/pdf', nom: 'devis.pdf', cle: null, essais: 0 } });
  });

  it('purge (RG-02) : un historique n’est purgé qu’une fois importé', async () => {
    const vieux = await stocker(historique([{ id: CANDIDAT, messages: [message(CANDIDAT, 'wamid.cand.3', 40, 'Toujours disponible')] }]), new Date(MAINTENANT.getTime() - 40 * JOUR));
    const existe = async () => (await getDb().select().from(schema.webhookWhatsapp).where(eq(schema.webhookWhatsapp.id, vieux))).length === 1;
    await reception.purgerWebhooks(MAINTENANT);
    expect(await existe()).toBe(true);
    await reception.importerHistorique(MAINTENANT);
    expect(await getDb().select().from(schema.messageWhatsapp).where(eq(schema.messageWhatsapp.waId, 'wamid.cand.3'))).toHaveLength(1);
    await reception.purgerWebhooks(MAINTENANT);
    expect(await existe()).toBe(false);
  });
});
