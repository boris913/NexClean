// COM2-01 RG-02 : purge des corps bruts des webhooks WhatsApp ; POST-04 RG-10 : conversation
// WhatsApp dans l'export « Mes données » ; effacement des corps bruts à la suppression du candidat.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { baseDisponible, configurerEnvironnementTest, reinitialiserBase } from './aide';

configurerEnvironnementTest();
vi.spyOn(console, 'info').mockImplementation(() => {});

describe.skipIf(!baseDisponible)('WhatsApp : conservation des données (intégration)', async () => {
  const os = await import('node:os');
  const path = await import('node:path');
  const fs = await import('node:fs/promises');
  process.env.STORAGE_DIR = await fs.mkdtemp(path.join(os.tmpdir(), 'nexclean-whatsapp-conservation-'));

  const { eq, inArray } = await import('drizzle-orm');
  const { getDb, schema } = await import('@/lib/db');
  const reception = await import('@/lib/whatsapp/reception');
  const candidats = await import('@/lib/candidats/service');
  const exportSvc = await import('@/lib/candidats/export');

  const JOUR = 86_400_000;
  const MAINTENANT = new Date();
  const IL_Y_A = (jours: number) => new Date(MAINTENANT.getTime() - jours * JOUR);
  let seq = 0;

  const corps = (numero: string, texte: string) => ({
    object: 'whatsapp_business_account',
    entry: [{ id: 'WABA', changes: [{ field: 'messages', value: { contacts: [{ profile: { name: 'Awa' }, wa_id: numero }], messages: [{ from: numero, id: `wamid.${numero}.${++seq}`, timestamp: '1762851600', type: 'text', text: { body: texte } }] } }] }],
  });
  const webhook = async (valeurs: Partial<typeof schema.webhookWhatsapp.$inferInsert> & { corps: unknown }) =>
    (await getDb().insert(schema.webhookWhatsapp).values(valeurs).returning({ id: schema.webhookWhatsapp.id }))[0]!.id;
  const restants = async (ids: number[]) => (await getDb().select({ id: schema.webhookWhatsapp.id }).from(schema.webhookWhatsapp).where(inArray(schema.webhookWhatsapp.id, ids))).map((x) => x.id).sort((a, b) => a - b);
  const nouveauCandidat = async () => {
    const telephone = `+2376905${String(++seq).padStart(5, '0')}`;
    const [c] = await getDb().insert(schema.candidat).values({ nom: 'Ngo', prenom: `Awa${seq}`, telephone, whatsapp: telephone, email: `awa-wa${seq}@exemple.test`, statut: 'a_contacter' }).returning();
    return c!;
  };

  beforeAll(async () => {
    await reinitialiserBase();
  });

  it('purge les corps bruts de plus de 30 jours, traités ou abandonnés ; garde les autres', async () => {
    const vieuxTraite = await webhook({ corps: corps('237690000001', 'a'), recuLe: IL_Y_A(31), traiteLe: IL_Y_A(31), essais: 1 });
    const vieuxAbandonne = await webhook({ corps: corps('237690000002', 'b'), recuLe: IL_Y_A(40), essais: reception.MAX_ESSAIS, erreur: 'échec' });
    const vieuxEnAttente = await webhook({ corps: corps('237690000003', 'c'), recuLe: IL_Y_A(31), essais: 1 });
    const recent = await webhook({ corps: corps('237690000004', 'd'), recuLe: IL_Y_A(29), traiteLe: IL_Y_A(29), essais: 1 });
    // Historique synchronisé au raccordement : seule copie tant qu'il n'est pas importé.
    const historique = await webhook({ corps: { object: 'whatsapp_business_account', entry: [{ id: 'WABA', changes: [{ field: 'history', value: { history: [{ threads: [{ id: '237690000005' }] }] } }] }] }, recuLe: IL_Y_A(60), traiteLe: IL_Y_A(60), essais: 1 });

    expect(await reception.purgerWebhooks(MAINTENANT)).toBe(2);
    expect(await restants([vieuxTraite, vieuxAbandonne, vieuxEnAttente, recent, historique])).toEqual([vieuxEnAttente, recent, historique]);
    const [j] = await getDb().select().from(schema.journalAudit).where(eq(schema.journalAudit.action, 'whatsapp.webhooks_purges'));
    expect(j!.details).toMatchObject({ nombre: 2 });
    // Idempotente.
    expect(await reception.purgerWebhooks(MAINTENANT)).toBe(0);
  });

  it('export « Mes données » : la conversation WhatsApp du candidat et son accord aux messages promotionnels, rien d’un autre', async () => {
    const c = await nouveauCandidat();
    const autre = await nouveauCandidat();
    const [conv] = await getDb().insert(schema.conversation).values({ numero: c.whatsapp!, candidatId: c.id }).returning();
    const [convAutre] = await getDb().insert(schema.conversation).values({ numero: autre.whatsapp!, candidatId: autre.id }).returning();
    const [auteur] = await getDb().select({ id: schema.user.id }).from(schema.user).limit(1);
    await getDb()
      .insert(schema.messageWhatsapp)
      .values([
        { conversationId: conv!.id, waId: `wamid.exp.${seq}.1`, sens: 'entrant', origine: 'client', type: 'text', texte: 'Bonjour, je suis disponible', horodatage: IL_Y_A(3) },
        { conversationId: conv!.id, waId: `wamid.exp.${seq}.2`, sens: 'sortant', origine: 'back_office', type: 'text', texte: 'Merci, à demain', horodatage: IL_Y_A(2), auteurId: auteur?.id ?? null, statut: 'lu', modele: 'Proposition de poste' },
        { conversationId: conv!.id, waId: `wamid.exp.${seq}.3`, sens: 'entrant', origine: 'client', type: 'document', texte: '', media: { mediaId: 'm1', mime: 'application/pdf', nom: 'attestation.pdf', cle: 'cle-interne-secrete' }, horodatage: IL_Y_A(1) },
        { conversationId: convAutre!.id, waId: `wamid.exp.${seq}.4`, sens: 'entrant', origine: 'client', type: 'text', texte: 'Message d’une autre personne', horodatage: IL_Y_A(1) },
      ]);
    await getDb().insert(schema.consentementWhatsapp).values([
      { numero: c.whatsapp!, accordLe: IL_Y_A(10), formulation: 'J’accepte', canal: 'whatsapp', retireLe: IL_Y_A(5) },
      { numero: autre.whatsapp!, accordLe: IL_Y_A(10), formulation: 'J’accepte', canal: 'whatsapp' },
    ]);

    const e = await exportSvc.construireExportCandidat(c.id, MAINTENANT);
    expect(e.whatsapp.messages).toEqual([
      { le: IL_Y_A(3).toISOString(), de: 'Vous', type: 'Texte', texte: 'Bonjour, je suis disponible', pieceJointe: null },
      { le: IL_Y_A(2).toISOString(), de: 'NEXCLEAN', type: 'Texte', texte: 'Merci, à demain', pieceJointe: null },
      { le: IL_Y_A(1).toISOString(), de: 'Vous', type: 'Document', texte: '', pieceJointe: 'attestation.pdf' },
    ]);
    expect(e.whatsapp.messagesPromotionnels).toEqual([{ numero: c.whatsapp!, accordLe: IL_Y_A(10).toISOString(), formulation: 'J’accepte', retireLe: IL_Y_A(5).toISOString() }]);
    const json = JSON.stringify(e);
    for (const interdit of ['autre personne', 'cle-interne-secrete', 'Proposition de poste', auteur?.id ?? '§', '"lu"']) expect(json).not.toContain(interdit);

    const pdf = await exportSvc.exporterDonnees(c.id, 'pdf', null, MAINTENANT);
    expect(new TextDecoder().decode(pdf.octets.slice(0, 5))).toBe('%PDF-');
  });

  it('à la suppression du candidat, les corps bruts traités qui citent son numéro sont effacés aussitôt', async () => {
    const c = await nouveauCandidat();
    const numero = c.whatsapp!.slice(1);
    const voisin = `${numero}9`; // même début de numéro : ne doit pas être touché
    const sien = await webhook({ corps: corps(numero, 'mon message'), traiteLe: MAINTENANT, essais: 1 });
    const enAttente = await webhook({ corps: corps(numero, 'pas encore traité'), essais: 0 });
    const autre = await webhook({ corps: corps(voisin, 'autre'), traiteLe: MAINTENANT, essais: 1 });
    const historique = await webhook({ corps: { entry: [{ changes: [{ field: 'history', value: { history: [{ threads: [{ id: numero }, { id: '237699999999' }] }] } }] }] }, traiteLe: MAINTENANT, essais: 1 });
    await getDb().insert(schema.conversation).values({ numero: c.whatsapp!, candidatId: c.id });

    expect(await candidats.effacerDonneesCandidat({ id: c.id, email: null, prenom: c.prenom, nom: c.nom }, MAINTENANT, 'demande')).toBe(true);
    expect(await restants([sien, enAttente, autre, historique])).toEqual([enAttente, autre, historique]);
    expect(await getDb().select().from(schema.conversation).where(eq(schema.conversation.candidatId, c.id))).toHaveLength(0);
  });
});
