// Variables des modèles de messages WhatsApp (MVP1-05 RG-15). Module pur.

export const VARIABLES = {
  'client.contact': 'Nom du contact (ou du client)',
  'client.nom': 'Nom du client / de l’entreprise',
  'dossier.numero': 'Numéro du dossier',
  'dossier.type': 'Type de dossier',
  'dossier.ville': 'Ville du dossier',
  'dossier.lien_suivi': 'Lien de la page de suivi',
  'referent.prenom': 'Prénom du référent',
  'referent.telephone': 'Téléphone du référent',
  'postes.resume': 'Résumé des postes (recrutement)',
  // Modèles candidat (MVP2-02) : proposés sur la fiche candidat, jamais dans un dossier.
  'candidat.prenom': 'Prénom du candidat',
  'candidat.nom': 'Nom du candidat',
  'candidat.lien_espace': 'Lien de l’espace candidat',
  'candidat.lien_profil': 'Lien pour compléter le profil candidat',
  'candidat.lien_reinitialisation': 'Lien de réinitialisation du mot de passe (généré par le référent)',
  // Modèles de proposition (MVP2-03) : proposés sur une Proposition du dossier, jamais ailleurs.
  'poste.intitule': 'Intitulé du poste proposé',
  'proposition.client': 'Client de la proposition',
  'proposition.candidat': 'Candidat proposé (prénom et initiale du nom)',
  'proposition.lien_profil': 'Lien d’accès temporaire au profil (généré à l’envoi, 7 jours)',
  'entretien.date': 'Date et heure de l’entretien',
  'entretien.lieu': 'Lieu de l’entretien',
  'placement.date': 'Date de prise de poste prévue',
  'placement.lien_attestation': 'Lien d’accès temporaire à l’attestation de prise de poste (généré à l’envoi)',
  // Modèle « Envoi du devis » (MVP2-04 RG-10) : proposé par « Valider et envoyer », jamais dans la liste du dossier.
  'devis.numero': 'Numéro et version du devis (ou de l’avenant)',
  'devis.montant': 'Montant total TTC du devis',
  'devis.acompte': 'Montant de l’acompte',
  'devis.validite': 'Date limite de validité du devis',
  // Modèle « Relance solde » (MVP2-05 RG-09) : proposé dans le dossier seulement quand un solde est impayé.
  'solde.facture': 'Numéro de la facture de solde impayée',
  'solde.emise_le': 'Date d’émission de la facture de solde',
  'solde.reste': 'Reste à payer sur le solde',
  // Modèle « Rappel de rendez-vous » (COM1-02 RG-02) : envoyé automatiquement, jamais dans la liste du dossier.
  'rendezvous.type': 'Type du rendez-vous (visite sur site, appel…)',
  'rendezvous.date': 'Date et heure du rendez-vous',
  'rendezvous.lieu': 'Lieu du rendez-vous',
} as const;

export type Variable = keyof typeof VARIABLES;
export type ContexteMessage = Partial<Record<Variable, string>>;

const RE = /\{\{\s*([^{}]*?)\s*\}\}/g;

export const variablesDe = (texte: string) => [...texte.matchAll(RE)].map((m) => m[1]!);

/** Première variable inconnue du texte, ou null (RG-15 : bloque l'enregistrement). */
export function variableInconnue(texte: string): string | null {
  return variablesDe(texte).find((v) => !(v in VARIABLES)) ?? null;
}

/** Modèle destiné aux candidats : il utilise au moins une variable `candidat.*` (MVP2-02). */
export const estModeleCandidat = (texte: string) => variablesDe(texte).some((v) => v.startsWith('candidat.'));

const PREFIXES_PROPOSITION = ['poste.', 'proposition.', 'entretien.', 'placement.'];

/**
 * Modèle lié à une Proposition (MVP2-03) : il utilise une variable `poste.*`, `proposition.*`,
 * `entretien.*` ou `placement.*`. Il n'est proposé que sur une Proposition (au candidat s'il utilise
 * aussi une variable `candidat.*`, sinon au client), jamais dans la liste du dossier ni de la fiche candidat.
 */
export const estModeleProposition = (texte: string) => variablesDe(texte).some((v) => PREFIXES_PROPOSITION.some((p) => v.startsWith(p)));

/** Modèle d'envoi d'un devis (MVP2-04) : il utilise au moins une variable `devis.*`. */
export const estModeleDevis = (texte: string) => variablesDe(texte).some((v) => v.startsWith('devis.'));

/** Modèle de relance d'un solde impayé (MVP2-05) : il utilise au moins une variable `solde.*`. */
export const estModeleSolde = (texte: string) => variablesDe(texte).some((v) => v.startsWith('solde.'));

/** Modèle de rappel de rendez-vous (COM1-02 RG-02) : il utilise au moins une variable `rendezvous.*`. */
export const estModeleRendezVous = (texte: string) => variablesDe(texte).some((v) => v.startsWith('rendezvous.'));

/** Remplace les variables `{{x}}` par leur valeur ; une valeur absente donne une chaîne vide. */
export const remplacerVariables = (texte: string, valeurs: Readonly<Record<string, string | null | undefined>>) => texte.replace(RE, (_, v: string) => (Object.hasOwn(valeurs, v) ? (valeurs[v] ?? '') : ''));

/** Remplace les variables ; une valeur absente donne une chaîne vide. */
export const rendreMessage = (texte: string, ctx: ContexteMessage) => remplacerVariables(texte, ctx);
