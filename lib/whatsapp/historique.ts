// COM2-01 RG-12 : lecture de l'historique synchronisé au raccordement (coexistence, webhook `history`)
// — module pur. L'import dans les conversations est dans ./reception.ts.
import { e164, mediaDu, texteDuMessage, TYPES_IGNORES, type MediaRecu, type SensMessage, type StatutMessage } from './evenements';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any;

/** Message d'un fil de l'historique ; `statut` : dernier état connu d'un message envoyé. */
export interface MessageHistorique {
  waId: string;
  sens: SensMessage;
  /** Numéro du correspondant (E.164). */
  numero: string;
  horodatage: Date;
  type: string;
  texte: string;
  media: MediaRecu | null;
  statut: StatutMessage | null;
}

/** Pièce jointe transmise après coup (moins de 14 jours) pour un message `media_placeholder` du même wamid. */
export interface MediaHistorique {
  waId: string;
  type: string;
  texte: string;
  media: MediaRecu | null;
}

/** Pièce jointe : l'historique n'en transmet pas le contenu (`media_placeholder`). */
const texteHistorique = (m: Json) => (m?.type === 'media_placeholder' ? 'Pièce jointe (contenu non transmis par l’historique)' : texteDuMessage(m));

const STATUTS_HISTORIQUE: Record<string, StatutMessage> = { SENT: 'envoye', DELIVERED: 'remis', READ: 'lu', PLAYED: 'lu', ERROR: 'echec' };

/**
 * Lit un webhook `history` : `value.history[].threads[].messages[]` (un fil par correspondant, `id` =
 * son numéro), ou `value.messages[]` pour les pièces jointes transmises après coup. Un message
 * envoyé par l'entreprise a pour `from` le numéro de l'entreprise (et pas de `from_user_id`).
 * Fils sans numéro (identifiant WhatsApp seul) : ignorés. Module pur.
 */
export function lireHistorique(corps: Json): { messages: MessageHistorique[]; medias: MediaHistorique[]; erreurs: string[] } {
  const r = { messages: [] as MessageHistorique[], medias: [] as MediaHistorique[], erreurs: [] as string[] };
  for (const entree of corps?.entry ?? []) {
    for (const ch of entree.changes ?? []) {
      if (ch.field !== 'history') continue;
      const v = ch.value ?? {};
      const entreprise = e164(v.metadata?.display_phone_number);
      for (const morceau of v.history ?? []) {
        for (const e of morceau.errors ?? []) r.erreurs.push(`${e.code ?? ''} ${e.title ?? e.message ?? ''}`.trim());
        for (const fil of morceau.threads ?? []) {
          const numero = e164(fil.id ?? fil.context?.wa_id);
          if (!numero || numero === entreprise) continue;
          for (const m of fil.messages ?? []) {
            if (!m?.id || TYPES_IGNORES.includes(m.type)) continue;
            // `from` absent : numéro de l'utilisateur indisponible, le message vient donc de lui.
            const de = e164(m.from);
            const sens: SensMessage = m.from_user_id || !de || de === numero ? 'entrant' : 'sortant';
            r.messages.push({
              waId: String(m.id),
              sens,
              numero,
              horodatage: new Date(Number(m.timestamp ?? 0) * 1000),
              type: String(m.type ?? 'inconnu'),
              texte: texteHistorique(m),
              media: mediaDu(m),
              statut: sens === 'sortant' ? (STATUTS_HISTORIQUE[String(m.history_context?.status ?? '').toUpperCase()] ?? null) : null,
            });
          }
        }
      }
      for (const m of v.messages ?? []) {
        if (m?.id) r.medias.push({ waId: String(m.id), type: String(m.type ?? 'inconnu'), texte: texteDuMessage(m), media: mediaDu(m) });
      }
    }
  }
  return r;
}
