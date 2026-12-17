// RG-22 : fiche dossier — onglets Résumé, Demandes, Postes, Devis (REC, MVP2-04), Finances (REC, MVP2-05), Propositions, Documents, Historique, Notes.
import Link from 'next/link';
import { forbidden, notFound } from 'next/navigation';
import { exigerCollaborateur } from '@/lib/authz/session';
import { lireDossier, dossiersDuClient } from '@/lib/dossiers/lecture';
import { peutTraiter } from '@/lib/dossiers/acces';
import { CATEGORIES_DOCUMENT, CATEGORIES_DOCUMENT_GENERE, LIBELLES_CATEGORIE_DOCUMENT } from '@/lib/dossiers/service';
import { STATUTS, PHASES, estCircuitDevis, phaseDe, transitionsProposees } from '@/lib/dossiers/statuts';
import { devisAccepte, etatDevisDossier } from '@/lib/devis/lignes';
import { situationFinanciere } from '@/lib/encaissements/lecture';
import { lienDevisDossier } from '@/lib/devis/effets';
import { formaterMontant } from '@/lib/devis/domaine';
import { DOSSIER_TYPES } from '@/lib/domain/referentiels';
import { SOURCES } from '@/lib/acquisition/source';
import { formatHorodatage } from '@/lib/audit-lecture';
import { formaterTelephone } from '@/lib/telephone';
import { listesLieux } from '@/lib/geo/service';
import { env } from '@/lib/env';
import { FileText, Search } from 'lucide-react';
import { Alerte, Carte, EtatVide, Onglets, Pastille, TitrePage } from '@/components/backoffice/ui';
import * as A from './Actions';
import { formaterFCFA } from '@/lib/dossiers/formulaire-personnel';
import { getDb } from '@/lib/db';
import { evaluerCandidats } from '@/lib/dossiers/attribution';
import { contexteDossier, listerModeles } from '@/lib/modeles/service';
import { rendreMessage } from '@/lib/modeles/variables';
import { etatEnvoi, nomsModelesApprouves } from '@/lib/whatsapp/envoi';
import { estFinal } from '@/lib/dossiers/statuts';
import { peutAccederVivier } from '@/lib/candidats/acces';
import { lienTrouverCandidats } from '@/lib/candidats/recherche';
import { offresDesLignes } from '@/lib/offres/service';
import { candidaturesDuDossier, lienCandidaturesOffre } from '@/lib/candidats/candidatures';
import { lienFicheCandidat } from '@/lib/candidats/attribution';
import { STATUTS_CANDIDATURE } from '@/lib/candidats/formulaire-candidature';
import { STATUTS_OFFRE } from '@/lib/offres/domaine';
import { peut } from '@/lib/authz/permissions';
import { quartiersGeolocalises } from '@/lib/candidats/vivier';
import { etatRecherche, lienOngletPropositions } from '@/lib/propositions/service';
import SectionPropositions from './SectionPropositions';
import SectionDevis from './SectionDevis';
import SectionFactures from './SectionFactures';
import SectionFinances from './SectionFinances';
import SectionRendezVous from './SectionRendezVous';
import SectionCopilote from './SectionCopilote';

/** MVP1-03 RG-06 : estimation enregistrée dans la Demande (preuve de ce qui a été affiché). */
function estimationMontree(donnees: unknown): string | null {
  const e = (donnees as { estimation?: { commission?: unknown; personnes?: unknown; montant?: unknown } } | null)?.estimation;
  if (!e || typeof e.montant !== 'number' || typeof e.commission !== 'number' || typeof e.personnes !== 'number') return null;
  return `${formaterFCFA(e.montant)} (${e.personnes} × ${formaterFCFA(e.commission)})`;
}

export const metadata = { title: 'Dossier' };

const ONGLETS = [
  ['resume', 'Résumé'],
  ['demandes', 'Demandes'],
  ['postes', 'Postes'],
  ['devis', 'Devis'],
  ['finances', 'Finances'],
  ['propositions', 'Propositions'],
  ['documents', 'Documents'],
  ['historique', 'Historique'],
  ['notes', 'Notes'],
] as const;
type Onglet = (typeof ONGLETS)[number][0];

const LIBELLE_EVENEMENT: Record<string, string> = {
  creation: 'Création',
  transition: 'Statut',
  modification: 'Modification',
  attribution: 'Attribution',
  reaffectation: 'Réaffectation',
  note: 'Note',
  document: 'Document',
  rattachement: 'Rattachement',
  whatsapp: 'WhatsApp',
  lien_suivi: 'Lien de suivi',
  client: 'Client',
  proposition: 'Proposition',
  placement: 'Placement',
};

/** Campagne UTM du premier contact relevé sur le site (COM1-01 RG-02). */
function campagne(attribution: unknown): string | null {
  const c = (attribution as { premier?: { utmCampaign?: unknown } } | null)?.premier?.utmCampaign;
  return typeof c === 'string' && c ? c : null;
}

export default async function PageDossier({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ onglet?: string }> }) {
  const c = await exigerCollaborateur();
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) notFound();
  const fiche = await lireDossier(id, c);
  if (!fiche) notFound();
  if (fiche === 'interdit') forbidden();

  const { onglet: o } = await searchParams;
  const onglet: Onglet = ONGLETS.some(([k]) => k === o) ? (o as Onglet) : 'resume';
  const { dossier: d, client } = fiche;
  const traiter = peutTraiter(c, d.referentId);
  const direction = c.roles.includes('direction');
  const lienSuivi = `${env().BETTER_AUTH_URL}/suivi/${d.jetonSuivi}`;
  const onglets = ONGLETS.filter(([k]) => (k !== 'postes' && k !== 'propositions' && k !== 'devis' && k !== 'finances') || d.type === 'REC');
  const derniereDemande = fiche.demandes.at(-1);
  const recu = (derniereDemande?.donnees as { client?: Record<string, string | null> } | undefined)?.client;
  const listes = onglet === 'resume' && traiter ? await listesLieux() : [];
  const cibles =
    onglet === 'demandes' && traiter
      ? (await dossiersDuClient(client.id, d.id, c)).filter((x) => !['cloture', 'refuse', 'sans_suite'].includes(x.statut)).map((x) => ({ id: x.id, numero: x.numero }))
      : [];
  // MVP1-05 : réaffectation (Direction) et modèles WhatsApp (référent du dossier).
  const peutReaffecter = onglet === 'resume' && c.roles.includes('direction') && !estFinal(d.statut);
  const candidats = peutReaffecter ? (await evaluerCandidats(getDb(), d)).sort((x, y) => x.raisons.length - y.raisons.length || x.charge - y.charge) : [];
  const modeles =
    onglet === 'resume' && traiter
      ? await (async () => {
          const [ctx, approuves] = await Promise.all([contexteDossier(d.id, { id: c.id, nom: c.nom }), nomsModelesApprouves()]);
          return (await listerModeles({ type: d.type, actifsSeulement: true, soldeImpaye: !!ctx['solde.facture'] })).map((m) => ({ nom: m.nom, texte: rendreMessage(m.texte, ctx), approuve: approuves.has(m.nom) }));
        })()
      : [];
  // COM2-02 RG-11 : envoi direct possible (API configurée, fenêtre de 24 h ou modèle approuvé).
  const etat = onglet === 'resume' && traiter ? await etatEnvoi(client.whatsapp) : null;
  const canal = { actif: etat?.actif ?? false, finFenetre: etat?.finFenetre ? formatHorodatage(etat.finFenetre) : null };
  // Dossier sans référent : l'attribution est l'action principale (en tête) ; sinon en fin de résumé.
  const reaffectation = peutReaffecter ? <A.Reaffecter dossierId={d.id} referentActuel={d.referentId} candidats={candidats.map(({ id, nom, charge, raisons }) => ({ id, nom, charge, raisons }))} /> : null;
  // MVP2-02 RG-16 : « Trouver des candidats » depuis une ligne de poste (accès au vivier requis).
  const trouver =
    onglet === 'postes' && d.type === 'REC' && fiche.lignes.length > 0 && (await peutAccederVivier(c))
      ? { villeId: d.villeId, quartierId: d.quartierId, quartierGeolocalise: !!d.quartierId && (await quartiersGeolocalises([d.quartierId])).has(d.quartierId) }
      : null;
  // ADR 0013 §3 : offre publique pré-remplie depuis une ligne de poste (brouillon à relire).
  const offresLignes = trouver && peut(c.roles, 'offre.gerer') ? await offresDesLignes(fiche.lignes.map((l) => l.id)) : null;
  // ADR 0015 §3 : candidatures reçues sur les offres liées aux lignes de ce Dossier.
  const candidaturesLignes = trouver ? await candidaturesDuDossier(d.id, c) : [];
  // MVP2-03 : décompte « X placés / Y demandés » en résumé, dès l'exécution du dossier de recrutement.
  const recherche = onglet === 'resume' && d.type === 'REC' && ['execution', 'termine', 'cloture'].includes(phaseDe(d.statut)) ? await etatRecherche(d.id, c) : null;
  // MVP2-04 RG-08 : sur un dossier REC, les statuts du devis suivent l'onglet Devis (sauf mode transitoire).
  const etatDevis = onglet === 'resume' && traiter && d.type === 'REC' ? await etatDevisDossier(d.id) : null;
  // MVP2-05 RG-05, RG-08 : avec un devis intégré accepté, « Acompte reçu » / « Solde reçu » suivent les Encaissements.
  const encaissementsIntegres = !!etatDevis && !!(await devisAccepte(d.id));
  const optionsTransition = etatDevis
    ? {
        circuitDevis: estCircuitDevis({ type: d.type, statut: d.statut, aDesDevis: etatDevis.aDesDevis, aUnDevisExterne: fiche.documents.some((x) => x.categorie === 'devis_externe') }),
        dernierDevisRefuse: etatDevis.dernierDevisRefuse,
        encaissementsIntegres,
      }
    : {};
  // MVP2-05 RG-05 : sur un Dossier « Accepté », indication « acompte partiel : X / Y ».
  const acompte = onglet === 'resume' && d.type === 'REC' && d.statut === 'accepte' ? (await situationFinanciere(d.id))?.etatAcompte ?? null : null;
  const coordonneesDifferentes = !!recu && (recu.nom !== client.nom || (recu.contact ?? null) !== (client.contact ?? null) || (!!recu.email && recu.email !== client.email));

  return (
    <>
      <TitrePage
        titre={d.numero}
        retour={{ href: '/admin/dossiers', libelle: 'Dossiers' }}
        description={
          <>
            {DOSSIER_TYPES[d.type]} · <span className="font-medium text-ink-700">{client.nom}</span> · {fiche.referentNom ? `Référent : ${fiche.referentNom}` : 'Non attribué'}
          </>
        }
      >
        <Pastille ton={d.statut === 'a_completer' ? 'orange' : phaseDe(d.statut) === 'issue' ? 'rouge' : 'vert'} point>
          {STATUTS[d.statut]}
        </Pastille>
      </TitrePage>

      <Onglets
        libelle="Onglets du dossier"
        onglets={onglets.map(([k, libelle]) => ({
          href: `?onglet=${k}`,
          libelle,
          actif: onglet === k,
          compteur: k === 'documents' && fiche.documents.length > 0 ? fiche.documents.length : k === 'demandes' && fiche.demandes.length > 1 ? fiche.demandes.length : null,
        }))}
      />

      {onglet === 'resume' && (
        <div className="grid gap-4 lg:grid-cols-3 lg:items-start">
          <div className="space-y-4 lg:col-span-2">
            {peutReaffecter && !d.referentId && reaffectation}
            <SectionCopilote dossierId={d.id} traiter={traiter} derniereActionLe={d.derniereActionLe} />
            {traiter && <A.ChangerStatut dossierId={d.id} encaissementsIntegres={encaissementsIntegres} options={transitionsProposees(d.type, d.statut, direction, optionsTransition).map((s) => ({ code: s, libelle: STATUTS[s] }))} />}
            {traiter && optionsTransition.circuitDevis && ['en_qualification', 'devis_pret', 'devis_envoye'].includes(d.statut) && (
              <Alerte type="info">
                Le devis se prépare, s’envoie et s’accepte dans l’onglet <Link href={lienDevisDossier(d.id)} className="font-medium text-primary underline">Devis</Link> : le statut du dossier suit le devis.
              </Alerte>
            )}
            {acompte && (acompte.etat === 'partiel' || acompte.etat === 'non_paye') && (
              <Alerte type="info">
                {acompte.etat === 'partiel' ? <strong className="tabular-nums">{acompte.libelle.replace(/^a/, 'A')}</strong> : <>Acompte attendu : <strong className="tabular-nums">{formaterMontant(acompte.du)}</strong></>}
                {' '}— « Acompte reçu » suit les paiements : enregistrez-les dans l’onglet <Link href={`?onglet=finances`} className="font-medium text-primary underline">Finances</Link>.
              </Alerte>
            )}
            <Carte titre="Client">
              <dl className="text-sm grid grid-cols-[6.5rem,1fr] gap-x-4 gap-y-2.5 [&>dt]:text-ink-500 [&>dd]:min-w-0 [&>dd]:text-ink-900">
                <dt className="text-ink-500">Nom</dt><dd>{client.nom} ({client.type})</dd>
                {client.contact && (<><dt className="text-ink-500">Contact</dt><dd>{client.contact}</dd></>)}
                <dt className="text-ink-500">WhatsApp</dt>
                <dd><a className="text-primary" href={`https://wa.me/${client.whatsapp.replace('+', '')}`} target="_blank" rel="noopener noreferrer">{formaterTelephone(client.whatsapp)}</a></dd>
                {client.autreTelephone && (<><dt className="text-ink-500">Autre tél.</dt><dd><a className="text-primary" href={`tel:${client.autreTelephone}`}>{formaterTelephone(client.autreTelephone)}</a></dd></>)}
                {client.email && (<><dt className="text-ink-500">E-mail</dt><dd className="break-all">{client.email}</dd></>)}
              </dl>
              {traiter && <A.EnvoyerWhatsApp dossierId={d.id} numero={client.whatsapp} modeles={modeles} canal={canal} />}
              {traiter && coordonneesDifferentes && recu && <A.CoordonneesRecues dossierId={d.id} clientId={client.id} recu={{ nom: recu.nom ?? null, contact: recu.contact ?? null, email: recu.email ?? null }} />}
            </Carte>
            <Carte titre="Lieu et besoin">
              <dl className="text-sm grid grid-cols-[6.5rem,1fr] gap-x-4 gap-y-2.5 [&>dt]:text-ink-500 [&>dd]:min-w-0 [&>dd]:text-ink-900 mb-3">
                <dt className="text-ink-500">Ville</dt><dd>{fiche.ville ?? d.villeAutre ?? '—'}</dd>
                <dt className="text-ink-500">Quartier</dt><dd>{fiche.quartier ?? d.quartierAutre ?? '—'}</dd>
                {d.lieu && (<><dt className="text-ink-500">Lieu</dt><dd>{d.lieu}</dd></>)}
                {d.secteur && (<><dt className="text-ink-500">Secteur</dt><dd>{d.secteur}</dd></>)}
              </dl>
              {d.description && <p className="text-sm whitespace-pre-wrap bg-ink-50 border border-ink-100 rounded-lg p-3 text-ink-800">{d.description}</p>}
              {traiter && (
                <A.ModifierLieu
                  dossierId={d.id}
                  listes={listes}
                  valeur={{ villeId: d.villeId, villeAutre: d.villeAutre, quartierId: d.quartierId, quartierAutre: d.quartierAutre, lieu: d.lieu, secteur: d.secteur, description: d.description }}
                  type={d.type}
                  statut={d.statut}
                />
              )}
            </Carte>
          </div>
          <div className="space-y-4">
            {recherche && (
              <section id="propositions" className="scroll-mt-4">
                <Carte titre="Recherche de candidats" actions={<Link href={lienOngletPropositions(d.id)} className="text-sm font-medium text-primary py-2">Propositions →</Link>}>
                  <ul className="-my-1 divide-y divide-ink-100 text-sm">
                    {recherche.lignes.map((l) => (
                      <li key={l.id} className="flex justify-between gap-3 py-2">
                        <span className="min-w-0 text-ink-800">{l.intitule}</span>
                        <span className={`shrink-0 tabular-nums ${l.places >= l.nombre ? 'text-brand-900 font-medium' : 'text-ink-600'}`}>{l.places} placé{l.places > 1 ? 's' : ''} / {l.nombre} demandé{l.nombre > 1 ? 's' : ''}</span>
                      </li>
                    ))}
                  </ul>
                  {recherche.clotureLe ? (
                    <p className="text-xs text-ink-600 mt-3">Recherche clôturée : {recherche.placementsRetenus} placement(s) retenu(s).</p>
                  ) : recherche.echeance ? (
                    <p className="text-xs text-ink-600 mt-3">Échéance de la recherche : {formatHorodatage(recherche.echeance)}{recherche.annonces.length ? ` · ${recherche.annonces.length} placement(s) annoncé(s) à confirmer` : ''}</p>
                  ) : null}
                </Carte>
              </section>
            )}
            <SectionRendezVous dossierId={d.id} traiter={traiter} ouvert={!estFinal(d.statut)} referentId={d.referentId} />
            <Carte titre="Suivi client">
              <p className="text-sm text-ink-600 mb-2">Phase affichée au client : <strong>{PHASES[phaseDe(d.statut)]}</strong></p>
              <A.LienSuivi dossierId={d.id} lien={lienSuivi} peutRegenerer={traiter} />
            </Carte>
            {d.referentId && reaffectation}
          </div>
        </div>
      )}

      {onglet === 'demandes' && (
        <div className="space-y-3">
          {fiche.demandes.map((dem) => (
            <Carte key={dem.id} titre={`Demande n° ${dem.id}`} actions={<span className="text-xs text-ink-500">{formatHorodatage(dem.creeLe)}</span>}>
              <p className="text-sm text-ink-600 mb-2">Canal : {dem.canal} · Formulaire : {dem.formulaire} · Source : <strong>{SOURCES[dem.source]}</strong>{campagne(dem.attribution) && ` (campagne « ${campagne(dem.attribution)} »)`}</p>
              {estimationMontree(dem.donnees) && <p className="text-sm text-ink-800 mb-2">Estimation montrée au client : {estimationMontree(dem.donnees)}</p>}
              <details>
                <summary className="cursor-pointer text-sm text-primary py-1">Données reçues (non modifiables)</summary>
                <pre className="mt-1 text-xs bg-ink-50 border border-ink-100 rounded-lg p-3 overflow-x-auto whitespace-pre-wrap break-all text-ink-700">{JSON.stringify(dem.donnees, null, 2)}</pre>
              </details>
              {traiter && <A.CorrigerSource dossierId={d.id} demandeId={dem.id} source={dem.source} />}
              {traiter && <A.Rattacher dossierId={d.id} demandeId={dem.id} cibles={cibles} />}
            </Carte>
          ))}
        </div>
      )}

      {onglet === 'postes' && d.type === 'REC' && (
        <Carte titre={`Postes (${fiche.lignes.reduce((s, l) => s + l.nombre, 0)} personnes)`}>
          {traiter ? (
            <A.ModifierPostes dossierId={d.id} lignes={fiche.lignes.map(({ id: _i, dossierId: _d, ordre: _o, ...l }) => l)} voirSalaire={fiche.voirSalaire} />
          ) : (
            <ul className="space-y-2 text-sm">
              {fiche.lignes.map((l) => (
                <li key={l.id} className="border border-ink-100 rounded-lg p-3">
                  <strong>{l.intitule}</strong> × {l.nombre} {l.typeContrat && `· ${l.typeContrat}`} {l.experience && `· ${l.experience}`}
                  {l.missions && <p className="text-ink-600">{l.missions}</p>}
                </li>
              ))}
            </ul>
          )}
          {trouver && (
            <div className="mt-4 pt-3 border-t border-ink-100">
              <h3 className="text-sm font-semibold text-ink-900 mb-2">Trouver des candidats</h3>
              <ul className="flex flex-wrap gap-2">
                {fiche.lignes.map((l) => (
                  <li key={l.id}>
                    <Link href={lienTrouverCandidats(l, trouver)} className="inline-flex items-center gap-2 min-h-11 sm:min-h-10 px-3 rounded-lg bg-brand-50 ring-1 ring-inset ring-brand-600/20 text-sm font-medium text-brand-900 hover:bg-brand-100">
                      <Search aria-hidden className="h-4 w-4" />
                      Trouver des candidats : {l.intitule}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {offresLignes && (
            <div className="mt-4 pt-3 border-t border-ink-100">
              <h3 className="text-sm font-semibold text-ink-900 mb-2">Offres publiques</h3>
              <ul className="space-y-2 text-sm">
                {fiche.lignes.map((l) => {
                  const liees = offresLignes.filter((o) => o.lignePosteId === l.id);
                  return (
                    <li key={l.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="text-ink-800">{l.intitule} :</span>
                      {liees.map((o) => (
                        <Link key={o.id} href={`/admin/offres/${o.id}`} className="text-primary hover:underline">
                          {STATUTS_OFFRE[o.statut]} — {o.titre}
                        </Link>
                      ))}
                      {!estFinal(d.statut) && !liees.some((o) => o.statut !== 'fermee') && (
                        <Link href={`/admin/offres/nouvelle?ligne=${l.id}`} className="text-primary hover:underline">
                          + Créer une offre
                        </Link>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
          {trouver && candidaturesLignes.length > 0 && (
            <div className="mt-4 pt-3 border-t border-ink-100">
              <h3 className="text-sm font-semibold text-ink-900 mb-2">Candidatures reçues sur les offres ({candidaturesLignes.length})</h3>
              <ul className="divide-y divide-ink-100 text-sm">
                {candidaturesLignes.map((k) => (
                  <li key={k.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <span className="min-w-0">
                      <Link href={lienFicheCandidat(k.candidatId)} className="font-medium text-primary hover:underline">
                        {k.prenom} {k.nom}
                      </Link>
                      <span className="text-ink-500"> · {k.offreTitre} · {formatHorodatage(k.creeLe)}{k.referentNom ? ` · ${k.referentNom}` : ''}</span>
                    </span>
                    <Pastille ton={k.statut === 'retenue' ? 'vert' : k.statut === 'refusee' ? 'rouge' : 'neutre'}>{STATUTS_CANDIDATURE[k.statut]}</Pastille>
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-xs text-ink-500">
                Le traitement (retenue / refusée) se fait dans{' '}
                {[...new Map(candidaturesLignes.map((k) => [k.offreSlug, k.offreTitre])).entries()].map(([slug, titre], i) => (
                  <span key={slug}>
                    {i > 0 && ', '}
                    <Link href={lienCandidaturesOffre(slug)} className="text-primary hover:underline">Candidatures — {titre}</Link>
                  </span>
                ))}
                . Pour présenter un candidat au client, créez une Proposition depuis l’onglet Propositions.
              </p>
            </div>
          )}
        </Carte>
      )}

      {onglet === 'devis' && d.type === 'REC' && <SectionDevis dossierId={d.id} demandeur={c} traiter={traiter} statutDossier={d.statut} />}

      {onglet === 'finances' && d.type === 'REC' && <SectionFinances dossierId={d.id} demandeur={c} traiter={traiter} referentId={d.referentId} statutDossier={d.statut} />}

      {onglet === 'propositions' && d.type === 'REC' && <SectionPropositions dossierId={d.id} demandeur={c} traiter={traiter} />}

      {onglet === 'documents' && (
        <div className="space-y-4">
          {traiter && <A.AjouterDocument dossierId={d.id} categories={Object.entries(CATEGORIES_DOCUMENT).map(([code, libelle]) => ({ code, libelle }))} />}
          <SectionFactures dossierId={d.id} demandeur={c} traiter={traiter} />
          <Carte titre="Documents">
            {fiche.documents.length === 0 ? (
              <EtatVide icone={FileText} titre="Aucun document." description={traiter ? 'Ajoutez un devis, un contrat ou une pièce du client avec le formulaire ci-dessus.' : undefined} />
            ) : (
              <ul className="-my-2 divide-y divide-ink-100">
                {fiche.documents.map((doc) => (
                  <li key={doc.id} className="py-3 flex items-center justify-between gap-3">
                    <span aria-hidden className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-ocean-50 text-ocean-600">
                      <FileText className="h-4 w-4" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <a href={`/admin/documents/${doc.id}`} target="_blank" rel="noopener" className="text-primary font-medium break-all">{doc.nom}</a>
                      <p className="text-xs text-ink-500">
                        {LIBELLES_CATEGORIE_DOCUMENT[doc.categorie]} · {Math.ceil(doc.taille / 1024)} Ko · {doc.auteurNom ?? '—'} · {formatHorodatage(doc.creeLe)}
                      </p>
                    </div>
                    {traiter && !(doc.categorie in CATEGORIES_DOCUMENT_GENERE) && (direction || (doc.auteurId === c.id && Date.now() - doc.creeLe.getTime() < 86_400_000)) && <A.SupprimerDocument dossierId={d.id} documentId={doc.id} />}
                  </li>
                ))}
              </ul>
            )}
          </Carte>
        </div>
      )}

      {(onglet === 'historique' || onglet === 'notes') && (
        <div className="space-y-4">
          {onglet === 'notes' && traiter && <A.AjouterNote dossierId={d.id} />}
          <ol className="relative space-y-3 before:absolute before:left-[11px] before:top-2 before:bottom-2 before:w-px before:bg-ink-200">
            {fiche.evenements
              .filter(({ ev }) => onglet === 'historique' || ev.type === 'note')
              .map(({ ev, auteurNom }) => (
                <li key={ev.id} className="relative pl-9 text-sm">
                  <span aria-hidden className={`absolute left-[5px] top-3.5 h-3 w-3 rounded-full ring-4 ring-ink-50 ${ev.type === 'transition' ? 'bg-primary' : ev.type === 'note' ? 'bg-amber-500' : 'bg-ink-300'}`} />
                  <div className="bg-white border border-ink-200/70 rounded-xl p-3 shadow-sm">
                  <div className="flex flex-wrap justify-between gap-2 text-xs text-ink-500 mb-1">
                    <span>
                      <span className="font-semibold text-ink-700">{LIBELLE_EVENEMENT[ev.type] ?? ev.type}</span> · {auteurNom ?? (ev.auteurId ? '—' : 'Système / client')}
                    </span>
                    <span className="tabular-nums">{formatHorodatage(ev.horodatage)}</span>
                  </div>
                  {ev.deStatut || ev.versStatut ? (
                    <p>{ev.deStatut ? `${STATUTS[ev.deStatut]} → ` : ''}{ev.versStatut ? STATUTS[ev.versStatut] : ''}</p>
                  ) : null}
                  {ev.commentaire && <p className="whitespace-pre-wrap">{ev.commentaire}</p>}
                  {(ev.type === 'attribution' || ev.type === 'reaffectation') && typeof (ev.apres as { regle?: unknown } | null)?.regle === 'string' && (
                    <p className="text-xs text-ink-600">Règle : {(ev.apres as { regle: string }).regle}</p>
                  )}
                  {ev.type === 'whatsapp' && typeof (ev.apres as { texte?: unknown } | null)?.texte === 'string' && (
                    <p className="whitespace-pre-wrap text-xs bg-ink-50 border border-ink-100 rounded-lg p-2.5 mt-1.5">{(ev.apres as { texte: string }).texte}</p>
                  )}
                  {(ev.avant != null || ev.apres != null) && ev.type !== 'note' && (
                    <details>
                      <summary className="cursor-pointer text-xs text-primary py-1">Avant / après</summary>
                      <pre className="text-xs bg-ink-50 border border-ink-100 rounded-lg p-2.5 overflow-x-auto whitespace-pre-wrap break-all text-ink-700">{JSON.stringify({ avant: ev.avant, apres: ev.apres }, null, 2)}</pre>
                    </details>
                  )}
                  </div>
                </li>
              ))}
          </ol>
        </div>
      )}
    </>
  );
}
