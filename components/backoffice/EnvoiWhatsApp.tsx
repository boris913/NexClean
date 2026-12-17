'use client';
// Envoi WhatsApp depuis une fiche (COM2-02 RG-11) : envoi direct par l'API quand WhatsApp le permet,
// « Ouvrir WhatsApp » (wa.me, ADR 0005) toujours possible en secours. Commun au client et au candidat.
import { useState, type ReactNode } from 'react';
import { Alerte, classeBouton, classeChamp, classeLibelle, type ResultatAction } from './ui';

export interface CanalWhatsApp {
  /** Envoi par l'API configuré (jeton et numéro). */
  actif: boolean;
  /** Fin de la fenêtre de 24 h ouverte par le dernier message du destinataire (libellé), sinon null. */
  finFenetre: string | null;
}

export interface ModeleEnvoi {
  nom: string;
  texte: string;
  /** Version Meta approuvée : envoi possible hors de la fenêtre de 24 h, texte non modifiable. */
  approuve: boolean;
}

export type Destinataire = 'client' | 'candidat';

export const MESSAGE_LIBRE = 'Message libre';
export const lienWhatsApp = (numero: string, texte: string) => `https://wa.me/${numero.replace(/^\+/, '')}?text=${encodeURIComponent(texte)}`;
export const classeWhatsApp = `${classeBouton('principal', true)} !bg-whatsapp !text-ink-900 hover:!bg-whatsapp-hover text-center`;

function useAction() {
  const [r, setR] = useState<ResultatAction | null>(null);
  const [envoi, setEnvoi] = useState(false);
  const lancer = async (fn: () => Promise<ResultatAction>) => {
    setEnvoi(true);
    const res = await fn();
    setEnvoi(false);
    setR(res);
    return res;
  };
  const retour: ReactNode = r ? r.ok ? r.message && <Alerte type="succes">{r.message}</Alerte> : <Alerte>{r.erreur}</Alerte> : null;
  return { lancer, envoi, retour };
}

/** « Envoyer » si l'envoi direct est possible ; « Ouvrir WhatsApp » (noté dans l'historique) toujours. */
export function BoutonsEnvoiWhatsApp({ numero, texte, direct, envoyer, noter, onEnvoye }: { numero: string; texte: string; direct: boolean; envoyer: () => Promise<ResultatAction>; noter: () => Promise<ResultatAction>; onEnvoye: () => void }) {
  const { lancer, envoi, retour } = useAction();
  return (
    <div className="space-y-2">
      {retour}
      {direct && (
        <button
          type="button"
          disabled={envoi || !texte.trim()}
          className={classeWhatsApp}
          onClick={async () => {
            if ((await lancer(envoyer)).ok) onEnvoye();
          }}
        >
          {envoi ? 'Envoi…' : 'Envoyer'}
        </button>
      )}
      <a href={lienWhatsApp(numero, texte)} target="_blank" rel="noopener noreferrer" onClick={() => void lancer(noter)} className={direct ? `${classeBouton('secondaire', true)} text-center` : classeWhatsApp}>
        Ouvrir WhatsApp
      </a>
    </div>
  );
}

/** Consigne affichée sous le message, selon le canal et le modèle choisi. */
export function consigneEnvoi(canal: CanalWhatsApp, approuve: boolean, d: Destinataire): string {
  const qui = d === 'client' ? 'le client' : 'le candidat';
  if (!canal.actif) return 'L’envoi depuis le Back-Office n’est pas activé : le message part de votre WhatsApp.';
  if (canal.finFenetre) return `${d === 'client' ? 'Le client' : 'Le candidat'} a écrit récemment : texte libre possible jusqu’au ${canal.finFenetre}.`;
  if (approuve) return `Modèle approuvé par Meta, envoyé tel quel. Pour le personnaliser, il faut que ${qui} vous ait écrit depuis moins de 24 h.`;
  return `Envoi direct impossible : ${qui} n’a pas écrit depuis 24 h et ce message n’est pas un modèle approuvé par Meta. Envoyez-le depuis votre WhatsApp.`;
}

/** Choix d'un modèle (ou message libre), aperçu modifiable, puis envoi. */
export function FormulaireWhatsApp({
  id,
  numero,
  modeles,
  canal,
  destinataire,
  envoyer,
  noter,
}: {
  id: string;
  numero: string;
  modeles: ModeleEnvoi[];
  canal: CanalWhatsApp;
  destinataire: Destinataire;
  envoyer: (nom: string, texte: string) => Promise<ResultatAction>;
  noter: (nom: string, texte: string) => Promise<ResultatAction>;
}) {
  const [nom, setNom] = useState('');
  const [texte, setTexte] = useState('');
  const [envoye, setEnvoye] = useState(false);
  const approuve = !!modeles.find((m) => m.nom === nom)?.approuve;
  const direct = canal.actif && (!!canal.finFenetre || approuve);
  // Hors fenêtre, Meta n'envoie que le texte approuvé : il n'est pas modifiable.
  const fige = direct && !canal.finFenetre;
  return (
    <div className="mt-3 space-y-2">
      {envoye && <Alerte type="succes">Message envoyé {destinataire === 'client' ? 'au client' : 'au candidat'}. Sa remise s’affiche dans l’historique.</Alerte>}
      <label htmlFor={id} className={classeLibelle}>Envoyer sur WhatsApp</label>
      <select
        id={id}
        value={nom}
        onChange={(e) => {
          setNom(e.target.value);
          setTexte(modeles.find((m) => m.nom === e.target.value)?.texte ?? '');
          setEnvoye(false);
        }}
        className={classeChamp}
      >
        <option value="">Choisir un message…</option>
        {modeles.map((m) => <option key={m.nom} value={m.nom}>{m.nom}</option>)}
        <option value={MESSAGE_LIBRE}>{MESSAGE_LIBRE}</option>
      </select>
      {nom && (
        <>
          <textarea aria-label="Message" rows={7} maxLength={4000} readOnly={fige} value={texte} onChange={(e) => setTexte(e.target.value)} className={`${classeChamp} ${fige ? 'bg-ink-50' : ''}`} />
          <p className="text-xs text-ink-500">{consigneEnvoi(canal, approuve, destinataire)}</p>
          <BoutonsEnvoiWhatsApp
            key={nom}
            numero={numero}
            texte={texte}
            direct={direct}
            envoyer={() => envoyer(nom, texte)}
            noter={() => noter(nom, texte)}
            onEnvoye={() => {
              // Formulaire refermé : pas de double envoi.
              setNom('');
              setTexte('');
              setEnvoye(true);
            }}
          />
        </>
      )}
    </div>
  );
}
