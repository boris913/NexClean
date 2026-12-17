# COM2-01 – WhatsApp Cloud API : réception centralisée

ADR de référence : 0005, 0006, 0025. Étape A : **réception seule**. Stéphanie continue de répondre depuis son téléphone (coexistence) ; le Back-Office voit tout.

## 0. Prérequis (bloquants, côté NEXCLEAN)

- Meta Business Manager au nom de NEXCLEAN, entreprise vérifiée, développeur ajouté avec un rôle limité.
- Application Meta créée, webhook configuré vers `https://nexclean.xyz/api/whatsapp/webhook`.
- Développement et recette **sur le numéro de test Meta**. Le numéro commercial n'est branché qu'après les vérifications de l'ADR 0025 §3 et l'accord écrit de NEXCLEAN.

## 1. User stories

- En tant que **Stéphanie**, je veux que chaque message reçu sur le WhatsApp commercial apparaisse dans le Back-Office, rattaché au bon client, afin qu'aucune demande ne se perde.
- En tant que **direction**, je veux voir les conversations non traitées et leur ancienneté.

## 2. Webhook

**RG-01** Point d'entrée `POST /api/whatsapp/webhook` : vérification de la signature `X-Hub-Signature-256` (secret de l'application) **avant** toute lecture ; requête non signée → 401, journalisée. `GET` gère le défi de vérification Meta.

**RG-02** Réponse 200 immédiate, traitement asynchrone ; idempotence sur l'identifiant de message WhatsApp (Meta peut renvoyer un même événement). Le corps brut, stocké avant traitement, est supprimé **30 jours** après sa réception une fois traité (ou abandonné après 3 essais) ; à la suppression ou à l'anonymisation d'un candidat, les corps déjà traités qui citent son numéro sont supprimés aussitôt. Exception : l'historique synchronisé au raccordement (`history`) tant qu'il n'est pas importé (RG-12), et les contacts synchronisés (`smb_app_state_sync`, non importés) : le corps brut en est la seule copie.

**RG-03** Types traités : texte, image, document, audio (note vocale), localisation, contact, réponses à boutons. Les médias sont téléchargés immédiatement (les URL Meta expirent) et stockés en interne (ADR 0003), 5 Mo max par fichier comme le reste du système (au-delà : lien conservé, marqué « trop volumineux »).

**RG-04** Les événements de statut (envoyé, remis, lu, échec) sont enregistrés sur le message concerné. Les messages envoyés depuis le téléphone (coexistence) arrivent aussi par webhook et sont enregistrés comme messages sortants « depuis l'application ».

## 3. Conversation et rattachement

**RG-05** Entité **Conversation** : un numéro WhatsApp (E.164) ↔ un Client (identifié par son numéro, CONTEXT.md). Premier message d'un numéro inconnu → création du Client (nom = nom de profil WhatsApp, à corriger).

**RG-06** Premier message d'une conversation sans Dossier ouvert → création d'une **Demande** `canal = whatsapp`, `source` déduite de la référence du texte prérempli (COM1-01 RG-05) sinon `whatsapp_direct`, puis d'un Dossier et attribution (MVP1-05). Le Dossier reste en phase *Nouveau* (« à qualifier ») ; son **type** est déduit des mots du message (« ménagère » → Recrutement, « gazon » → Espaces verts, Nettoyage par défaut) et la **ville / le quartier** cités sont reconnus dans le référentiel, pour que l'attribution automatique fonctionne. Le référent corrige le type si besoin (RG-07). *Pas de type « à qualifier » : aucun référent ne le traiterait (attribution impossible) et le préfixe du numéro ne change jamais.* Messages suivants du même client → ajoutés à la conversation ; s'il a un Dossier ouvert, ils apparaissent dans son historique, sans nouvelle Demande.

**RG-07** Le référent peut **rattacher** une conversation à un autre Dossier ou **requalifier** le type du Dossier ; journalisé.

**RG-11** **Contact personnel** : le téléphone commercial reçoit aussi des messages de proches. Depuis la conversation, la Direction (permission `messagerie.contact_personnel`) peut marquer le contact comme **personnel**, après confirmation. Ses messages suivants ne sont plus enregistrés (ni message, ni écho envoyé depuis le téléphone, ni statut, sous toutes les formes du numéro, y compris l'ancienne forme camerounaise à 8 chiffres), ne sont pas envoyés à l'IA et ne reçoivent aucune réponse automatique ; un message reçu entre la réception et le traitement est ignoré. Le marquage efface ce qui a déjà été conservé : messages et médias, numéro retiré des corps bruts des webhooks (un corps qui ne concerne que lui est supprimé), brouillons de l'agent, alertes de la conversation, et le Dossier et le Client créés par ses messages s'ils ne sont qu'une demande WhatsApp à qualifier (Nouveau, En qualification, À compléter ou Sans suite, ouvert par WhatsApp, rien d'engagé). Refus, sans rien effacer, si le numéro est celui d'un candidat ou si son Dossier est engagé, appartient à un autre client ou a été ouvert par un autre canal : rattacher d'abord la conversation (RG-07). Le Client est conservé s'il a d'autres Dossiers. Le marquage se retire : les messages suivants sont de nouveau traités comme ceux d'un client, ce qui a été effacé ne revient pas. Marquage et retrait sont journalisés (`whatsapp.contact_personnel`, `whatsapp.contact_personnel_retire`). Filtre « Contacts personnels » dans la Messagerie.

**RG-12** Historique synchronisé au raccordement (coexistence : jusqu'à 180 jours, par morceaux) : importé dans les conversations par la tâche planifiée, **pour les seuls numéros déjà connus** (conversation existante, candidat, client) ; les autres fils, dont les contacts personnels du téléphone, ne sont pas importés et leur corps brut est purgé à 30 jours (RG-02). Un message envoyé par l'entreprise (son numéro en `from`) est un message sortant « depuis le téléphone », avec son dernier statut connu. Messages passés : aucune Demande ni Dossier ouvert, aucune réponse automatique, pas d'agent, pas d'événement dans l'historique des Dossiers ; les dates de dernier message reçu et envoyé de la conversation avancent si l'historique est plus récent. Les pièces jointes arrivent sans contenu (« Pièce jointe ») ; Meta transmet à part celles des 14 derniers jours, qui complètent le message. Idempotent (identifiant de message) ; chaque webhook importé est journalisé (`whatsapp.historique_importe` : messages importés, numéros importés et ignorés, refus de partage).

## 4. Interface

**RG-08** Page **Messagerie** : liste des conversations (non lues d'abord, ancienneté du dernier message entrant), fil complet avec médias, lien vers le Client et le Dossier. Rafraîchissement automatique (≤ 15 s) sans recharger la page.

**RG-09** Une conversation est **non traitée** tant qu'aucune réponse (téléphone ou Back-Office) n'a suivi le dernier message entrant. Compteur dans la navigation ; non traitée depuis plus de 2 h ouvrées → notification au référent, 4 h → Direction (mêmes heures ouvrées que MVP1-05 RG-07).

**RG-10** Accès : le référent voit les conversations de ses Dossiers et, avec le service Recrutement, celles des candidats qu'il suit ; Stéphanie et la Direction voient tout (permission `messagerie.voir_tout`). Le Responsable finances n'a pas accès aux conversations.

## 5. Cas limites

- Message reçu pendant une panne du serveur : Meta renvoie les webhooks pendant plusieurs heures ; l'idempotence (RG-02) évite les doublons.
- Client qui écrit depuis un autre numéro : nouveau Client ; fusion manuelle possible (lot ultérieur), en attendant rattachement au Dossier existant (RG-07).
- Numéro d'un **Candidat** connu : la conversation est signalée « candidat » et n'ouvre pas de Dossier client ; renvoi vers la fiche candidat. Elle compte dans les conversations non traitées et suit les alertes de RG-09, adressées au référent du candidat.

## 6. Critères d'acceptation

- **RG-01** — *Étant donné* une requête au webhook avec une signature invalide, *alors* elle est rejetée et aucun message n'est créé.
- **RG-06** — *Étant donné* un numéro inconnu qui écrit « Bonjour [FB] je cherche une ménagère à Bonamoussadi », *alors* un Client, une Demande `source = facebook` et un Dossier attribué sont créés.
- **RG-11** — *Étant donné* un proche dont le premier message a créé un Client et un Dossier à qualifier, *quand* la Direction le marque comme contact personnel, *alors* ses messages, son Dossier, son Client et les corps bruts qui le citent sont effacés, pas ceux des autres contacts, et ses messages suivants ne sont plus enregistrés.
- **RG-12** — *Étant donné* un historique synchronisé portant les fils d'un candidat, d'un client et d'un contact inconnu, *alors* les deux premiers sont importés dans leur conversation (créée au besoin, rattachée au dossier ouvert du client), le troisième ne l'est pas, aucun Dossier n'est créé et aucun message n'est envoyé ; un second passage n'importe rien de plus.
- **RG-04** — *Étant donné* une réponse envoyée par Stéphanie depuis son téléphone, *alors* elle apparaît dans le fil du Back-Office et la conversation passe à « traitée ».
