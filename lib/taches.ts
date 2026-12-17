// Tâches planifiées (MVP1-05) : escalade des dossiers non attribués (RG-06), récapitulatif
// quotidien des dossiers sans action (RG-11), reprise des e-mails en attente (RG-13), expiration des
// devis (MVP2-04 RG-14), relance des soldes impayés (MVP2-05 RG-09).
// Exécution toutes les 15 minutes ; chaque tâche est idempotente (clés de notification).
import { and, eq, isNotNull, isNull, lt, notInArray } from 'drizzle-orm';
import { getDb, schema } from '@/lib/db';
import { lireParametre } from '@/lib/parametres';
import { envoyerNotificationsEnAttente, idsDirection, notifier } from '@/lib/notifications';
import { DOSSIER_TYPES } from '@/lib/domain/referentiels';
import { dateLocale, estApresHuitHeuresUnJourOuvre, prochaineEscalade } from '@/lib/dossiers/heures-ouvrees';
import { STATUTS_FINAUX } from '@/lib/dossiers/statuts';
import { executerSuppressionsDues } from '@/lib/candidats/service';
import { appliquerConservation } from '@/lib/candidats/conservation';
import { alerterCandidatsNonTraites, escaladerCandidatsNonAttribues } from '@/lib/candidats/escalade';
import { alerterEcheancesRecherche, signalerAccordsSansReponse } from '@/lib/propositions/service';
import { expirerDevis } from '@/lib/devis/service';
import { relancerSoldesImpayes } from '@/lib/encaissements/regularisation';
import { rappelerRendezVous } from '@/lib/rendezvous/service';
import { genererRapportsHebdomadaires } from '@/lib/commercial/rapport-service';
import { alerterConversationsNonTraitees, importerHistorique, purgerWebhooks, telechargerMediasEnAttente, traiterWebhooksEnAttente } from '@/lib/whatsapp/reception';
import { synchroniserModeles, synchroniserQualite } from '@/lib/whatsapp/envoi';
import { qualifierEnAttente } from '@/lib/ia/copilote';
import { iaActive } from '@/lib/ia/client';
import { purgerPistes } from '@/lib/veille/service';
import { collecterSourcesDues } from '@/lib/veille/sources';
import { fermerOffresEchues } from '@/lib/offres/service';

const JOUR_MS = 24 * 60 * 60 * 1000;

export async function escaladerNonAttribues(maintenant = new Date()): Promise<number> {
  const db = getDb();
  const [horaires, delai] = await Promise.all([lireParametre('heures_ouvrees'), lireParametre('delai_escalade_heures')]);
  const enFile = await db
    .select({ id: schema.dossier.id, numero: schema.dossier.numero, type: schema.dossier.type, enFileDepuis: schema.dossier.enFileDepuis, derniereRelanceLe: schema.dossier.derniereRelanceLe, client: schema.client.nom, villeNom: schema.ville.nom, villeAutre: schema.dossier.villeAutre })
    .from(schema.dossier)
    .innerJoin(schema.client, eq(schema.client.id, schema.dossier.clientId))
    .leftJoin(schema.ville, eq(schema.ville.id, schema.dossier.villeId))
    .where(and(isNull(schema.dossier.referentId), isNotNull(schema.dossier.enFileDepuis), notInArray(schema.dossier.statut, [...STATUTS_FINAUX])));
  const direction = enFile.length ? await idsDirection() : [];
  let n = 0;
  for (const d of enFile) {
    const echeance = prochaineEscalade(d.enFileDepuis!, d.derniereRelanceLe, delai, horaires);
    if (maintenant < echeance) continue;
    await db.transaction(async (tx) => {
      await notifier(
        {
          destinataires: direction,
          type: 'escalade',
          dossierId: d.id,
          titre: `Toujours non attribué : ${d.numero}`,
          texte: `Ce dossier attend un référent depuis le ${d.enFileDepuis!.toLocaleString('fr-FR', { timeZone: 'Africa/Douala', dateStyle: 'short', timeStyle: 'short' })} :\n${d.numero} — ${DOSSIER_TYPES[d.type]} — ${d.villeNom ?? d.villeAutre ?? 'ville non précisée'} — ${d.client}`,
          lien: `/admin/attribution`,
          cle: `escalade:${d.id}:${echeance.toISOString()}`,
          email: true,
          inApp: false,
        },
        tx,
      );
      await tx.update(schema.dossier).set({ derniereRelanceLe: maintenant }).where(eq(schema.dossier.id, d.id));
    });
    n++;
  }
  return n;
}

export async function signalerSansAction(maintenant = new Date()): Promise<number> {
  const [horaires, jours] = await Promise.all([lireParametre('heures_ouvrees'), lireParametre('jours_sans_action')]);
  if (!estApresHuitHeuresUnJourOuvre(maintenant, horaires)) return 0;
  const db = getDb();
  const jour = dateLocale(maintenant);
  const dossiers = await db
    .select({ id: schema.dossier.id, numero: schema.dossier.numero, referentId: schema.dossier.referentId, derniereActionLe: schema.dossier.derniereActionLe, client: schema.client.nom })
    .from(schema.dossier)
    .innerJoin(schema.client, eq(schema.client.id, schema.dossier.clientId))
    .innerJoin(schema.user, eq(schema.user.id, schema.dossier.referentId))
    .where(and(isNotNull(schema.dossier.referentId), eq(schema.user.active, true), notInArray(schema.dossier.statut, [...STATUTS_FINAUX]), lt(schema.dossier.derniereActionLe, new Date(maintenant.getTime() - jours * JOUR_MS))));
  const parReferent = new Map<string, typeof dossiers>();
  for (const d of dossiers) parReferent.set(d.referentId!, [...(parReferent.get(d.referentId!) ?? []), d]);
  for (const [referentId, liste] of parReferent) {
    await db.transaction(async (tx) => {
      for (const d of liste) {
        const n = Math.floor((maintenant.getTime() - d.derniereActionLe.getTime()) / JOUR_MS);
        await notifier({ destinataires: [referentId], type: 'sans_action', dossierId: d.id, titre: `Sans action depuis ${n} jours : ${d.numero}`, texte: `${d.numero} — ${d.client}`, lien: `/admin/dossiers/${d.id}`, cle: `sans_action:${d.id}:${jour}` }, tx);
      }
      await notifier(
        {
          destinataires: [referentId],
          type: 'recap_sans_action',
          titre: `${liste.length} dossier(s) sans action depuis ${jours} jours ou plus`,
          texte: `Dossiers à relancer :\n${liste.map((d) => `- ${d.numero} — ${d.client}`).join('\n')}`,
          lien: '/admin/dossiers',
          cle: `recap:${jour}`,
          email: true,
          inApp: false,
        },
        tx,
      );
    });
  }
  return dossiers.length;
}

export async function executerTaches(maintenant = new Date()) {
  const escalades = await escaladerNonAttribues(maintenant);
  const sansAction = await signalerSansAction(maintenant);
  // MVP2-01 RG-16 : suppressions de comptes candidats arrivées à échéance.
  const suppressionsCandidats = await executerSuppressionsDues(maintenant);
  // POST-04 (ADR 0017 §4) : relance à 24 mois d'inactivité, anonymisation 30 jours plus tard sans réponse.
  const conservationCandidats = await appliquerConservation(maintenant);
  // MVP2-02 RG-03 : candidats non attribués (Direction) et nouveaux candidats non traités (référent).
  const escaladesCandidats = await escaladerCandidatsNonAttribues(maintenant);
  const candidatsNonTraites = await alerterCandidatsNonTraites(maintenant);
  // MVP2-01 RG-14 : propositions sans réponse du candidat depuis 72 h ; MVP2-03 RG-20 : échéance de la recherche à J-5.
  const accordsSansReponse = await signalerAccordsSansReponse(maintenant);
  const echeancesRecherche = await alerterEcheancesRecherche(maintenant);
  // MVP2-04 RG-14 : devis envoyés non acceptés à la date de validité → expirés, référent notifié.
  const devisExpires = await expirerDevis(maintenant);
  // MVP2-05 RG-09 : factures de solde impayées 15 jours après émission, puis tous les 7 jours.
  const soldesRelances = await relancerSoldesImpayes(maintenant);
  // COM1-02 RG-02 : rappels de rendez-vous (veille 18 h, 1 h avant) et rendez-vous à clôturer.
  const rendezVous = await rappelerRendezVous(maintenant);
  // COM1-02 RG-09 : rapport commercial de la semaine écoulée, dès le lundi 7 h (une seule fois).
  const rapports = await genererRapportsHebdomadaires(maintenant);
  // COM2-01 : reprise des webhooks WhatsApp et des médias en échec, conversations sans réponse ; RG-02 : purge des corps bruts.
  const whatsapp = {
    webhooks: await traiterWebhooksEnAttente(200, maintenant),
    medias: await telechargerMediasEnAttente(50),
    nonTraitees: await alerterConversationsNonTraitees(maintenant),
    // RG-12 : historique synchronisé au raccordement, importé avant la purge (jamais bloquant).
    historique: await importerHistorique(maintenant).catch((e) => {
      console.error('[whatsapp] import de l’historique', e);
      return null;
    }),
    webhooksPurges: await purgerWebhooks(maintenant),
    modeles: 0,
    qualite: null as string | null,
  };
  // COM2-02 RG-03, RG-10 : statut des modèles Meta et note de qualité du numéro (un échec côté Meta n'arrête pas les tâches).
  try {
    whatsapp.qualite = await synchroniserQualite(maintenant);
    if (maintenant.getUTCMinutes() < 15) whatsapp.modeles = await synchroniserModeles(maintenant); // une fois par heure
  } catch (e) {
    console.error('[whatsapp] synchronisation Meta', e);
  }
  // COM3-01 RG-06 : qualification IA des nouvelles demandes (jamais bloquante).
  let qualifiees = 0;
  if (iaActive()) {
    try {
      qualifiees = await qualifierEnAttente(20, maintenant);
    } catch (e) {
      console.error('[ia] qualification', e);
    }
  }
  // COM4-01 RG-05 : collecte des sources automatisées échues (jamais bloquante) ; RG-02 : purge.
  let pistesCollectees = 0;
  try {
    pistesCollectees = await collecterSourcesDues(maintenant);
  } catch (e) {
    console.error('[veille] collecte', e);
  }
  const pistesPurgees = await purgerPistes(maintenant);
  // ADR 0013 : offres dont la date limite de candidature est passée → fermées (site à jour sous 10 min).
  const offresEchues = await fermerOffresEchues(maintenant);
  const emails = await envoyerNotificationsEnAttente(200);
  return { escalades, sansAction, suppressionsCandidats, conservationCandidats, escaladesCandidats, candidatsNonTraites, accordsSansReponse, echeancesRecherche, devisExpires, soldesRelances, rendezVous, rapports, whatsapp, qualifiees, pistesCollectees, pistesPurgees, offresEchues, emails };
}

