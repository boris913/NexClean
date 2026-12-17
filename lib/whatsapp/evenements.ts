// COM2-01 RG-03, RG-04 : lecture des webhooks WhatsApp Cloud API — module pur.
// Champs traités : `messages` (messages reçus et statuts des messages envoyés) et
// `smb_message_echoes` (coexistence : messages envoyés depuis l'application du téléphone).

export type SensMessage = 'entrant' | 'sortant';
export type OrigineMessage = 'client' | 'application' | 'back_office';
export type StatutMessage = 'envoye' | 'remis' | 'lu' | 'echec';

export interface MediaRecu {
  mediaId: string;
  mime: string | null;
  nom: string | null;
}

export interface MessageNormalise {
  genre: 'message';
  waId: string;
  sens: SensMessage;
  origine: OrigineMessage;
  /** Numéro du client (E.164). */
  numero: string;
  nomProfil: string | null;
  horodatage: Date;
  type: string;
  texte: string;
  media: MediaRecu | null;
}

export interface StatutNormalise {
  genre: 'statut';
  waId: string;
  statut: StatutMessage;
  horodatage: Date;
  erreur: string | null;
}

export type EvenementWhatsApp = MessageNormalise | StatutNormalise;

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any;

export const e164 = (waId: string | undefined | null) => {
  const recus = String(waId ?? '').replace(/\D/g, '');
  // Comptes camerounais antérieurs à la numérotation à 9 chiffres (2014) : WhatsApp garde le mobile
  // sans son « 6 » initial (2379xxxxxxx). On le rétablit, sinon l'ouverture du Dossier échoue.
  const chiffres = recus.replace(/^237([5-9]\d{7})$/, '2376$1');
  return chiffres.length >= 8 ? `+${chiffres}` : null;
};
const instant = (ts: string | number | undefined) => new Date(Number(ts ?? 0) * 1000);

const STATUTS: Record<string, StatutMessage> = { sent: 'envoye', delivered: 'remis', read: 'lu', failed: 'echec' };
/** Ni demande ni réponse : ne doivent ni ouvrir de Dossier, ni déclencher ou suspendre l'agent, ni alerter l'équipe. */
export const TYPES_IGNORES = ['reaction', 'system'];
const TYPES_MEDIA = ['image', 'document', 'audio', 'video', 'sticker'] as const;

/** Texte lisible d'un message, quel que soit son type (légende des médias, localisation, contact…). */
export function texteDuMessage(m: Json): string {
  switch (m?.type) {
    case 'text':
      return String(m.text?.body ?? '');
    case 'image':
    case 'video':
    case 'document':
      return String(m[m.type]?.caption ?? '');
    case 'audio':
      return m.audio?.voice ? 'Note vocale' : 'Fichier audio';
    case 'sticker':
      return 'Autocollant';
    case 'location': {
      const l = m.location ?? {};
      const nom = [l.name, l.address].filter(Boolean).join(', ');
      return `Localisation : ${nom ? `${nom} ` : ''}(${l.latitude}, ${l.longitude})`;
    }
    case 'contacts':
      return (m.contacts ?? [])
        .map((c: Json) => `Contact : ${c.name?.formatted_name ?? ''} ${(c.phones ?? []).map((p: Json) => p.phone).join(', ')}`.trim())
        .join('\n');
    case 'button':
      return String(m.button?.text ?? '');
    case 'interactive':
      return String(m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? '');
    case 'reaction':
      return `Réaction ${m.reaction?.emoji ?? ''}`.trim();
    default:
      return `[Message de type « ${m?.type ?? 'inconnu'} » non pris en charge]`;
  }
}

export function mediaDu(m: Json): MediaRecu | null {
  if (!TYPES_MEDIA.includes(m?.type)) return null;
  const x = m[m.type];
  return x?.id ? { mediaId: String(x.id), mime: x.mime_type ?? null, nom: x.filename ?? null } : null;
}

/** Événements normalisés d'un webhook ; ignore silencieusement ce qui n'est pas reconnu. */
export function lireWebhook(corps: Json): EvenementWhatsApp[] {
  if (corps?.object !== 'whatsapp_business_account') return [];
  const out: EvenementWhatsApp[] = [];
  for (const entree of corps.entry ?? []) {
    for (const ch of entree.changes ?? []) {
      const v = ch.value ?? {};
      if (ch.field === 'messages') {
        const noms = new Map<string, string>((v.contacts ?? []).map((c: Json) => [String(c.wa_id), c.profile?.name ?? null]));
        for (const m of v.messages ?? []) {
          const numero = e164(m.from);
          if (!numero || !m.id || TYPES_IGNORES.includes(m.type)) continue;
          out.push({ genre: 'message', waId: String(m.id), sens: 'entrant', origine: 'client', numero, nomProfil: noms.get(String(m.from)) ?? null, horodatage: instant(m.timestamp), type: String(m.type ?? 'inconnu'), texte: texteDuMessage(m), media: mediaDu(m) });
        }
        for (const s of v.statuses ?? []) {
          const statut = STATUTS[s.status];
          if (!statut || !s.id) continue;
          const err = s.errors?.[0];
          out.push({ genre: 'statut', waId: String(s.id), statut, horodatage: instant(s.timestamp), erreur: err ? `${err.code ?? ''} ${err.title ?? err.message ?? ''}`.trim() : null });
        }
      } else if (ch.field === 'smb_message_echoes') {
        for (const m of v.message_echoes ?? []) {
          const numero = e164(m.to);
          if (!numero || !m.id || TYPES_IGNORES.includes(m.type)) continue;
          out.push({ genre: 'message', waId: String(m.id), sens: 'sortant', origine: 'application', numero, nomProfil: null, horodatage: instant(m.timestamp), type: String(m.type ?? 'inconnu'), texte: texteDuMessage(m), media: mediaDu(m) });
        }
      }
    }
  }
  return out;
}

// ─── Contacts personnels (COM2-01 RG-11) ──────────────────────

/** Formes d'un même numéro chez WhatsApp (chiffres seuls) : E.164 et ancienne forme camerounaise à 8 chiffres. */
export function variantesNumero(numero: string): string[] {
  const chiffres = numero.replace(/\D/g, '');
  const ancien = chiffres.match(/^2376([5-9]\d{7})$/);
  const recent = chiffres.match(/^237([5-9]\d{7})$/);
  return [chiffres, ...(ancien ? [`237${ancien[1]}`] : []), ...(recent ? [`2376${recent[1]}`] : [])];
}

const LISTES_CORRESPONDANTS: [string, (x: Json) => unknown][] = [
  ['messages', (m) => m?.from],
  ['contacts', (c) => c?.wa_id],
  ['statuses', (s) => s?.recipient_id],
  ['message_echoes', (m) => m?.to],
  ['state_sync', (x) => x?.contact?.phone_number],
];
const chiffresDe = (n: unknown) => String(n ?? '').replace(/\D/g, '');

/** Numéros des correspondants cités dans un webhook (chiffres seuls), quel que soit le champ. */
export function numerosDuWebhook(corps: Json): Set<string> {
  const out = new Set<string>();
  for (const entree of corps?.entry ?? []) {
    for (const ch of entree?.changes ?? []) {
      const v = ch?.value ?? {};
      for (const [cle, numero] of LISTES_CORRESPONDANTS) if (Array.isArray(v[cle])) v[cle].forEach((x: Json) => out.add(chiffresDe(numero(x))));
      if (Array.isArray(v.history)) v.history.forEach((h: Json) => (h?.threads ?? []).forEach((t: Json) => out.add(chiffresDe(t?.id))));
    }
  }
  out.delete('');
  return out;
}

/**
 * Corps du webhook sans ce qui concerne les numéros donnés (chiffres seuls) : messages, échos,
 * statuts, profils, contacts synchronisés et fils d'historique. `null` s'il ne reste rien d'utile.
 */
export function sansNumeros(corps: Json, numeros: ReadonlySet<string>): Json | null {
  const vise = (n: unknown) => numeros.has(chiffresDe(n));
  let reste = false;
  const entry = (corps?.entry ?? []).map((entree: Json) => ({
    ...entree,
    changes: (entree?.changes ?? []).map((ch: Json) => {
      const v = { ...(ch?.value ?? {}) };
      let listes = false;
      let contenu = false;
      for (const [cle, numero] of LISTES_CORRESPONDANTS) {
        if (!Array.isArray(v[cle])) continue;
        listes = true;
        v[cle] = v[cle].filter((x: Json) => !vise(numero(x)));
        if (cle !== 'contacts' && v[cle].length) contenu = true;
      }
      if (Array.isArray(v.history)) {
        listes = true;
        v.history = v.history.map((h: Json) => ({ ...h, threads: (h?.threads ?? []).filter((t: Json) => !vise(t?.id)) }));
        if (v.history.some((h: Json) => h.threads.length)) contenu = true;
      }
      // Un changement sans correspondant (mise à jour du compte, des modèles…) est conservé tel quel.
      if (contenu || !listes) reste = true;
      return { ...ch, value: v };
    }),
  }));
  return reste ? { ...corps, entry } : null;
}
