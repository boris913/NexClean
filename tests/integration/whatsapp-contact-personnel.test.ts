// Contacts personnels du téléphone commercial (specs/COM2-01 RG-11) sur une vraie base PostgreSQL.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { baseDisponible, configurerEnvironnementTest, reinitialiserBase } from './aide';

configurerEnvironnementTest();
process.env.WHATSAPP_APP_SECRET = 'secret-application-meta-test';
vi.spyOn(console, 'info').mockImplementation(() => {});

describe.skipIf(!baseDisponible)('WhatsApp, contacts personnels (intégration)', async () => {
  const { eq, sql } = await import('drizzle-orm');
  type SQL = import('drizzle-orm').SQL;
  const { getDb, schema } = await import('@/lib/db');
  const geo = await import('@/lib/geo/service');
  const collab = await import('@/lib/collaborateurs/service');
  const rec = await import('@/lib/whatsapp/reception');
  const perso = await import('@/lib/whatsapp/personnel');

  const webhook = (field: string, value: object) => ({ object: 'whatsapp_business_account', entry: [{ id: 'WABA', changes: [{ field, value: { messaging_product: 'whatsapp', metadata: { phone_number_id: 'PNID' }, ...value } }] }] });
  const message = (from: string, id: string, body: string, ts: string) => ({ from, id, timestamp: ts, type: 'text', text: { body } });
  const recus = (msgs: ReturnType<typeof message>[]) => webhook('messages', { contacts: msgs.map((m) => ({ wa_id: m.from, profile: { name: `Profil ${m.from}` } })), messages: msgs });
  const echo = (to: string, id: string, body: string, ts: string) => webhook('smb_message_echoes', { message_echoes: [{ from: '237696370479', to, id, timestamp: ts, type: 'text', text: { body } }] });
  async function recevoir(corps: object) {
    const id = await rec.enregistrerWebhook(corps);
    await rec.traiterWebhooksEnAttente();
    return id;
  }
  const conv = async (numero: string) => (await getDb().select().from(schema.conversation).where(eq(schema.conversation.numero, numero)))[0];
  type Table = typeof schema.messageWhatsapp | typeof schema.dossier | typeof schema.client;
  const compter = async (table: Table, where?: SQL) => (await getDb().select({ n: sql<number>`count(*)::int` }).from(table).where(where))[0]!.n;
  const webhooksCitant = async (chiffres: string) => (await getDb().select({ id: schema.webhookWhatsapp.id }).from(schema.webhookWhatsapp).where(sql`${schema.webhookWhatsapp.corps}::text like ${`%${chiffres}%`}`)).length;

  let direction: { id: string; roles: ['direction'] };
  let referent: { id: string; roles: ['referent'] };

  beforeAll(async () => {
    await reinitialiserBase();
    await geo.initialiserReferentiel();
    direction = { id: (await collab.creerCollaborateur({ nom: 'Direction', email: 'direction-perso@nexclean.test', roles: ['direction'] }, { id: null })).userId, roles: ['direction'] };
    referent = { id: (await collab.creerCollaborateur({ nom: 'Référent', email: 'referent-perso@nexclean.test', roles: ['referent'] }, { id: null })).userId, roles: ['referent'] };
  });

  it('un proche écrit : conversation, Client et Dossier sont créés comme pour un client', async () => {
    await recevoir(recus([message('237690000001', 'wamid.P1', 'Bonsoir bébé', '1762851600'), message('237690000002', 'wamid.C1', 'Je cherche une ménagère', '1762851601')]));
    await recevoir(echo('237690000001', 'wamid.P2', 'On vient d’arriver', '1762851700'));
    const c = (await conv('+237690000001'))!;
    expect(c.dossierId).not.toBeNull();
    expect(await compter(schema.messageWhatsapp, eq(schema.messageWhatsapp.conversationId, c.id))).toBe(2);
  });

  it('seule la Direction peut marquer un contact personnel', async () => {
    const c = (await conv('+237690000001'))!;
    await expect(perso.marquerPersonnel(c.id, referent)).rejects.toThrow('Accès refusé');
  });

  it('RG-11 (critère) : le marquage efface messages, Dossier, Client et webhooks bruts du contact, pas ceux des autres', async () => {
    const c = (await conv('+237690000001'))!;
    const dossierId = c.dossierId!;
    const clientId = c.clientId!;
    const r = await perso.marquerPersonnel(c.id, direction);
    expect(r).toMatchObject({ messages: 2, dossier: expect.stringMatching(/^NET-/) });
    const apres = (await conv('+237690000001'))!;
    expect(apres).toMatchObject({ personnel: true, dossierId: null, clientId: null, dernierEntrantLe: null, automate: 'manuel', agent: 'coupe' });
    expect(await compter(schema.messageWhatsapp, eq(schema.messageWhatsapp.conversationId, c.id))).toBe(0);
    expect(await compter(schema.dossier, eq(schema.dossier.id, dossierId))).toBe(0);
    expect(await compter(schema.client, eq(schema.client.id, clientId))).toBe(0);
    expect(await webhooksCitant('237690000001')).toBe(0);
    // L'autre correspondant du même webhook est intact.
    const autre = (await conv('+237690000002'))!;
    expect(await compter(schema.messageWhatsapp, eq(schema.messageWhatsapp.conversationId, autre.id))).toBe(1);
    expect(await webhooksCitant('237690000002')).toBe(1);
    const [audit] = await getDb().select().from(schema.journalAudit).where(eq(schema.journalAudit.action, 'whatsapp.contact_personnel'));
    expect(audit).toMatchObject({ acteurId: direction.id, objetId: String(c.id) });
  });

  it('RG-11 : ses messages suivants ne sont plus conservés, y compris sous l’ancienne forme à 8 chiffres', async () => {
    expect(await recevoir(recus([message('237690000001', 'wamid.P3', 'Tu dors ?', '1762852000')]))).toBeNull();
    expect(await recevoir(recus([message('23790000001', 'wamid.P4', 'Réponds', '1762852001')]))).toBeNull();
    expect(await recevoir(echo('237690000001', 'wamid.P5', 'Oui', '1762852002'))).toBeNull();
    expect(await webhooksCitant('90000001')).toBe(0);
    expect(await compter(schema.messageWhatsapp, sql`${schema.messageWhatsapp.waId} in ('wamid.P3', 'wamid.P4', 'wamid.P5')`)).toBe(0);
    expect(await compter(schema.dossier)).toBe(1);
  });

  it('un Dossier déjà engagé n’est jamais effacé : refus, rien n’est supprimé', async () => {
    const autre = (await conv('+237690000002'))!;
    await getDb().update(schema.dossier).set({ statut: 'devis_envoye' }).where(eq(schema.dossier.id, autre.dossierId!));
    await expect(perso.marquerPersonnel(autre.id, direction)).rejects.toThrow('déjà engagé');
    expect((await conv('+237690000002'))!.personnel).toBe(false);
    expect(await compter(schema.messageWhatsapp, eq(schema.messageWhatsapp.conversationId, autre.id))).toBe(1);
  });

  it('retrait du marquage : les messages suivants sont de nouveau enregistrés', async () => {
    const c = (await conv('+237690000001'))!;
    await perso.retirerPersonnel(c.id, direction);
    await recevoir(recus([message('237690000001', 'wamid.P6', 'Bonjour, je voudrais un devis de nettoyage', '1762853000')]));
    expect(await compter(schema.messageWhatsapp, eq(schema.messageWhatsapp.conversationId, c.id))).toBe(1);
  });
});
