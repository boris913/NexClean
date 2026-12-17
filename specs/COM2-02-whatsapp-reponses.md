# COM2-02 – WhatsApp Cloud API : réponses, modèles, accusés automatiques

ADR de référence : 0005, 0025. Dépend de COM2-01.

## 1. User stories

- En tant que **référent**, je veux répondre au client directement depuis le Dossier, sans téléphone.
- En tant que **client**, je veux un accusé de réception immédiat, même la nuit.
- En tant que **Stéphanie**, je veux pouvoir reprendre la main à tout moment sur une réponse automatique.

## 2. Envoi

**RG-01** Zone de réponse dans le fil : texte libre, pièce jointe (document du Dossier via **lien d'accès temporaire**, ADR 0003 — jamais le fichier brut pour un devis ou une facture), modèle de message (MVP1-05 RG-14). *Mise en œuvre : le « lien d'accès temporaire » est celui de l'espace de suivi du client (page de suivi, vérification des 4 derniers chiffres, expiration 90 jours après la fermeture du Dossier), qui donne déjà accès aux devis, factures, reçus et attestations ; aucun fichier n'est envoyé par WhatsApp.*

**RG-02** **Fenêtre de service** : si le dernier message entrant date de moins de 24 h, texte libre autorisé. Au-delà, seul l'envoi d'un **modèle approuvé par Meta** est possible ; l'interface l'indique et propose les modèles éligibles.

**RG-03** Les modèles de messages gagnent un attribut « modèle Meta » (nom, catégorie utilitaire / marketing, langue, statut d'approbation synchronisé depuis l'API). Un modèle non approuvé ne peut pas être envoyé hors fenêtre.

**RG-04** L'envoi passe par l'interface de canal (ADR 0005) : succès → message enregistré avec son identifiant Meta et son statut ; échec → erreur affichée, proposition de repli `wa.me`.

**RG-05** « Valider et envoyer » (MVP2-04) envoie désormais réellement le message via l'API quand le canal est disponible ; l'historique enregistre la **remise effective** (statut Meta) et non plus seulement l'intention.

## 3. Réponses automatiques

**RG-06** Accusé de réception automatique au **premier message** d'une nouvelle conversation (ou après 7 jours de silence) : texte paramétrable, avec numéro de dossier et horaires. En dehors des heures ouvrées, variante « nous vous répondons dès [prochaine ouverture] ».

**RG-07** Réponses rapides par mots-clés (paramétrables) : horaires, zones couvertes, liste des services, lien de suivi de son dossier. Une réponse automatique n'envoie **jamais** de prix autre que l'Estimation de la grille.

**RG-08** **Reprise manuelle** : dès qu'un humain répond (Back-Office ou téléphone), les réponses automatiques de la conversation sont suspendues 12 h (paramètre). Bouton « Reprendre la main » / « Rendre la main à l'automate » par conversation.

## 4. Consentement

**RG-09** Un client qui écrit le premier vaut accord pour la conversation en cours. Tout envoi de modèle **marketing** exige un accord explicite enregistré (date, formulation, canal). Mots-clés `STOP` / `ARRET` → désinscription immédiate des messages marketing, confirmée au client, journalisée. Un **candidat** qui envoie `STOP` est traité de même ; sa demande figure dans l'historique de sa fiche (les autres réponses automatiques ne s'appliquent pas aux candidats).

**RG-10** Plafond d'envoi marketing paramétrable (défaut : 1 par client par semaine). Suivi de la **note de qualité** du numéro (API Meta) sur le tableau de bord ; passage en note basse → alerte Direction et suspension automatique des envois marketing.

## 5. Envoi depuis le Back-Office

**RG-11** La fiche candidat (MVP2-02), la fiche dossier (« Envoyer sur WhatsApp », dont « Relance solde » et un message libre) et les propositions (MVP2-03, au candidat ou au client) envoient réellement les messages par l'API. Fiche candidat : droit `candidat.traiter` sur le vivier ; dossier et propositions : droit de traiter le Dossier.
- dans la fenêtre de 24 h (RG-02) : texte libre ou modèle modifiable ; au-delà : modèle approuvé par Meta, envoyé sans modification ; sinon, `wa.me` reste proposé et le message est noté « préparé », jamais « envoyé » ;
- le lien de réinitialisation du mot de passe n'est envoyé directement que dans la fenêtre, et il est masqué dans le journal et dans la conversation ;
- l'historique de la fiche affiche la remise effective (statut Meta) ;
- la conversation est rattachée au candidat : sa réponse n'ouvre pas de Dossier client ;
- un message de proposition contenant un lien d'accès temporaire (profil, attestation) ne part directement que dans la fenêtre : un modèle Meta ne peut pas porter ce lien ; le lien est masqué dans l'historique ;
- un message envoyé depuis la fiche dossier est noté « WhatsApp envoyé » dans l'historique du Dossier ;
- après « Valider et envoyer » un devis (RG-05), si le message est parti par l'API, la carte du devis l'indique avec sa remise et « Ouvrir WhatsApp » devient « Renvoyer », replié ; en cas de non-remise, le renvoi manuel est proposé ;
- l'effacement des données du candidat (MVP2-01 RG-17, POST-04 RG-05) supprime aussi sa conversation et ses médias.

## 6. Critères d'acceptation

- **RG-02** — *Étant donné* un dernier message client vieux de 30 h, *quand* le référent tente un texte libre, *alors* l'envoi est bloqué et seuls les modèles approuvés sont proposés.
- **RG-08** — *Étant donné* une réponse de Stéphanie depuis son téléphone à 10 h, *quand* le client réécrit à 10 h 05, *alors* aucune réponse automatique ne part.
- **RG-09** — *Étant donné* un client qui envoie « STOP », *alors* il ne reçoit plus aucun modèle marketing et l'action est journalisée.
- **RG-09** — *Étant donné* un candidat qui envoie « STOP », *alors* la désinscription est enregistrée, confirmée et visible sur sa fiche.
- **RG-11** — *Étant donné* un client qui n'a pas écrit depuis 3 jours, *quand* le référent envoie « Relance solde » approuvé par Meta depuis la fiche dossier, *alors* le modèle part tel quel ; un texte modifié est refusé.
