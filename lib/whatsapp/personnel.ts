// Contacts personnels du téléphone commercial (specs/COM2-01 RG-11).
// Un contact marqué « personnel » n'est plus enregistré, n'est plus envoyé à l'IA et ne reçoit plus
// de réponse automatique. Le marquage efface ce qui a déjà été conservé : messages et médias,
// webhooks bruts, Dossier et Client créés par ses messages, brouillons de l'agent, alertes.
import { and, eq, inArray, like, or, sql } from 'drizzle-orm';
import { getDb, schema } from '@/lib/db';
import { journaliser } from '@/lib/audit';
import { peut } from '@/lib/authz/permissions';
import { ErreurMetier } from '@/lib/collaborateurs/service';
import type { Demandeur } from '@/lib/dossiers/acces';
import { getStockage } from '@/lib/fichiers/stockage';
import { numerosDuWebhook, sansNumeros, variantesNumero } from './evenements';

type Acteur = Demandeur & { ip?: string | null };
type Tx = Parameters<Parameters<ReturnType<typeof getDb>['transaction']>[0]>[0];

/** Statuts où un Dossier n'est qu'une demande à qualifier (ou classée sans suite) : rien n'a été engagé avec le contact. */
const STATUTS_EFFACABLES: readonly string[] = ['nouvelle_demande', 'attribuee', 'en_qualification', 'a_completer', 'sans_suite'];

export class ContactNonEffacable extends ErreurMetier {}

/** Numéros (chiffres seuls, toutes formes) des contacts personnels parmi ceux donnés. */
export async function numerosPersonnels(parmi: Iterable<string>): Promise<Set<string>> {
  const cherches = [...new Set([...parmi].flatMap(variantesNumero))];
  if (!cherches.length) return new Set();
  const lignes = await getDb()
    .select({ numero: schema.conversation.numero })
    .from(schema.conversation)
    .where(and(eq(schema.conversation.personnel, true), inArray(sql`regexp_replace(${schema.conversation.numero}, '\\D', '', 'g')`, cherches)));
  return new Set(lignes.flatMap((l) => variantesNumero(l.numero)));
}

/**
 * Retire des webhooks bruts tout ce qui concerne ces numéros (toutes formes) ; supprime ceux
 * dont il ne reste rien. Renvoie le nombre de webhooks modifiés ou supprimés.
 */
async function nettoyerWebhooks(tx: Tx, numeros: Set<string>): Promise<number> {
  const w = schema.webhookWhatsapp;
  const lignes = await tx
    .select({ id: w.id, corps: w.corps })
    .from(w)
    .where(or(...[...numeros].map((n) => like(sql`${w.corps}::text`, `%${n}%`))));
  let n = 0;
  for (const l of lignes) {
    if (![...numerosDuWebhook(l.corps)].some((x) => numeros.has(x))) continue;
    const reste = sansNumeros(l.corps, numeros);
    if (reste) await tx.update(w).set({ corps: reste }).where(eq(w.id, l.id));
    else await tx.delete(w).where(eq(w.id, l.id));
    n++;
  }
  return n;
}

/** Dossier créé par les messages du contact : effaçable seulement s'il n'est qu'une demande WhatsApp à qualifier. */
async function dossierEffacable(tx: Tx, dossierId: number, numero: string): Promise<{ id: number; numero: string; clientId: number } | null> {
  const [d] = await tx
    .select({ id: schema.dossier.id, numero: schema.dossier.numero, statut: schema.dossier.statut, clientId: schema.dossier.clientId, whatsapp: schema.client.whatsapp })
    .from(schema.dossier)
    .innerJoin(schema.client, eq(schema.client.id, schema.dossier.clientId))
    .where(eq(schema.dossier.id, dossierId));
  if (!d) return null;
  const refus = (raison: string) => new ContactNonEffacable(`Le dossier ${d.numero} ${raison} : ce contact ne peut pas être marqué personnel. Rattachez d’abord la conversation à un autre dossier ou traitez le dossier.`);
  if (d.whatsapp !== numero) throw refus('appartient à un autre client');
  if (!STATUTS_EFFACABLES.includes(d.statut)) throw refus('est déjà engagé');
  const demandes = await tx.select({ canal: schema.demande.canal, formulaire: schema.demande.formulaire }).from(schema.demande).where(eq(schema.demande.dossierId, d.id));
  if (demandes.some((x) => x.canal !== 'whatsapp' || x.formulaire !== 'whatsapp')) throw refus('a été ouvert par un autre canal');
  return d;
}

async function effacerDossier(tx: Tx, d: { id: number }) {
  await tx.delete(schema.evenementAgent).where(eq(schema.evenementAgent.dossierId, d.id));
  await tx.delete(schema.suggestionIa).where(eq(schema.suggestionIa.dossierId, d.id));
  await tx.update(schema.journalIa).set({ dossierId: null }).where(eq(schema.journalIa.dossierId, d.id));
  await tx.delete(schema.notification).where(eq(schema.notification.dossierId, d.id));
  await tx.delete(schema.evenementDossier).where(eq(schema.evenementDossier.dossierId, d.id));
  await tx.delete(schema.lignePoste).where(eq(schema.lignePoste.dossierId, d.id));
  await tx.delete(schema.demande).where(eq(schema.demande.dossierId, d.id));
  // Toute autre trace (rendez-vous, devis, document, piste…) fait échouer la suppression : refus.
  await tx.delete(schema.dossier).where(eq(schema.dossier.id, d.id));
}

/** RG-11 : marque le contact comme personnel et efface ce qui a été conservé ; journalisé. */
export async function marquerPersonnel(conversationId: number, a: Acteur): Promise<{ messages: number; dossier: string | null }> {
  if (!peut(a.roles, 'messagerie.contact_personnel')) throw new ErreurMetier('Accès refusé.');
  const cles: string[] = [];
  let resultat: { messages: number; dossier: string | null };
  try {
    resultat = await getDb().transaction(async (tx) => {
      const [c] = await tx.select().from(schema.conversation).where(eq(schema.conversation.id, conversationId)).for('update');
      if (!c) throw new ErreurMetier('Conversation introuvable.');
      if (c.personnel) return { messages: 0, dossier: null };
      if (c.candidatId) throw new ContactNonEffacable('Ce numéro est celui d’un candidat : il ne peut pas être marqué personnel.');
      const d = c.dossierId ? await dossierEffacable(tx, c.dossierId, c.numero) : null;

      const messages = await tx.delete(schema.messageWhatsapp).where(eq(schema.messageWhatsapp.conversationId, c.id)).returning({ media: schema.messageWhatsapp.media });
      for (const m of messages) if (m.media?.cle) cles.push(m.media.cle);
      await tx.delete(schema.evenementAgent).where(eq(schema.evenementAgent.conversationId, c.id));
      await tx.delete(schema.notification).where(eq(schema.notification.lien, `/admin/messagerie/${c.id}`));
      await tx
        .update(schema.conversation)
        .set({ personnel: true, dossierId: null, clientId: null, dernierEntrantLe: null, dernierSortantLe: null, automate: 'manuel', agent: 'coupe' })
        .where(eq(schema.conversation.id, c.id));
      if (d) await effacerDossier(tx, d);
      const clientId = d?.clientId ?? c.clientId;
      if (clientId) {
        // Client effacé s'il n'a plus rien (sinon il reste, avec ses autres dossiers).
        await tx.transaction(async (sp) => sp.delete(schema.client).where(eq(schema.client.id, clientId))).catch((e) => {
          if (codeErreur(e) !== '23503') throw e;
        });
      }
      const webhooks = await nettoyerWebhooks(tx, new Set(variantesNumero(c.numero)));
      await journaliser({ acteurType: 'collaborateur', acteurId: a.id, ip: a.ip ?? null, action: 'whatsapp.contact_personnel', objetType: 'conversation', objetId: c.id, details: { messages: messages.length, dossier: d?.numero ?? null, webhooks } }, tx);
      return { messages: messages.length, dossier: d?.numero ?? null };
    });
  } catch (e) {
    if (codeErreur(e) === '23503') throw new ContactNonEffacable('Ce contact a déjà un dossier engagé (rendez-vous, devis, document…) : il ne peut pas être marqué personnel.');
    throw e;
  }
  // Fichiers effacés après validation : une transaction annulée ne doit pas perdre de médias.
  for (const cle of cles) await getStockage().supprimer(cle).catch((e) => console.error('[whatsapp] média personnel', cle, e));
  return resultat;
}

/** RG-11 : le contact redevient un correspondant ordinaire (pour ses prochains messages) ; journalisé. */
export async function retirerPersonnel(conversationId: number, a: Acteur): Promise<void> {
  if (!peut(a.roles, 'messagerie.contact_personnel')) throw new ErreurMetier('Accès refusé.');
  const [c] = await getDb().update(schema.conversation).set({ personnel: false, automate: 'actif', agent: 'actif' }).where(and(eq(schema.conversation.id, conversationId), eq(schema.conversation.personnel, true))).returning({ id: schema.conversation.id });
  if (!c) throw new ErreurMetier('Conversation introuvable.');
  await journaliser({ acteurType: 'collaborateur', acteurId: a.id, ip: a.ip ?? null, action: 'whatsapp.contact_personnel_retire', objetType: 'conversation', objetId: conversationId });
}

function codeErreur(e: unknown): string | undefined {
  for (let x: unknown = e; x && typeof x === 'object'; x = (x as { cause?: unknown }).cause) {
    const code = (x as { code?: unknown }).code;
    if (typeof code === 'string') return code;
  }
  return undefined;
}
