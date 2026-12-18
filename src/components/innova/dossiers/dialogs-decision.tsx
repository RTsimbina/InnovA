'use client';

/**
 * Dialogs de décision du circuit (workflow REÇU 2026-12) — guidés par le
 * serveur : le rejet et les retours exigent un commentaire (≥ 10 caractères,
 * garde backend identique), le retour exige un destinataire NOMMé (annuaire
 * des comptes actifs du service cible). Toute erreur serveur est affichée
 * telle quelle (messages explicites — §8 du cahier).
 */

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { Ban, Undo2, Stethoscope, ArrowRightLeft, Banknote } from 'lucide-react';

interface UtilisateurAnnuaire { id: string; nom: string; email: string; role: string }

/** Dialogue REJET — commentaire justificatif obligatoire. */
export function DialogRejet({
  ouvert, onClose, onConfirm,
}: {
  ouvert: boolean;
  onClose: () => void;
  onConfirm: (motif: string) => void;
}) {
  const [motif, setMotif] = useState('');
  const valide = motif.trim().length >= 10;

  // Réinitialisation à l'ouverture — pattern documenté par React (« You Might
  // Not Need an Effect » : ajustement du state pendant le rendu, comparé au
  // rendu précédent) plutôt qu'un setState synchrone dans un useEffect
  // (react-hooks/set-state-in-effect : rendus en cascade).
  const [ouvertPrecedent, setOuvertPrecedent] = useState(ouvert);
  if (ouvert !== ouvertPrecedent) {
    setOuvertPrecedent(ouvert);
    if (ouvert) setMotif('');
  }

  return (
    <Dialog open={ouvert} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <Ban className="h-4 w-4 text-red-600" />
            Rejet définitif du dossier
          </DialogTitle>
          <DialogDescription>
            Le dossier sera clôturé : plus aucune poursuite du circuit ne sera possible.
            L&apos;historique complet est conservé. Un commentaire justifiant le rejet est
            obligatoire (10 caractères minimum).
          </DialogDescription>
        </DialogHeader>
        <Textarea
          value={motif}
          onChange={(e) => setMotif(e.target.value)}
          placeholder="Motif du rejet (ex : pièces incomplètes, prestation non couverte…)"
          rows={4}
          aria-label="Motif du rejet"
        />
        <div className="flex justify-end gap-2">
          <Button variant="outline" size="sm" onClick={onClose}>Annuler</Button>
          <Button
            variant="destructive"
            size="sm"
            disabled={!valide}
            onClick={() => onConfirm(motif.trim())}
          >
            Rejeter définitivement
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Dialogue RETOUR / RÉORIENTATION DCI — destinataire nommé (annuaire) + motif obligatoire. */
export function DialogRetour({
  ouvert, cible, onClose, onConfirm,
}: {
  ouvert: boolean;
  /** RETOURNE_GESTIONNAIRE (TECHNIQUE) | RETOURNE_DIRECTEUR_MEDICAL (SANTE) |
   *  TRANSMIS_DCI_COMPTA (réorientation Comptabilité → destinataire SANTE ou TECHNIQUE). */
  cible: 'RETOURNE_GESTIONNAIRE' | 'RETOURNE_DIRECTEUR_MEDICAL' | 'TRANSMIS_DCI_COMPTA';
  onClose: () => void;
  onConfirm: (destinataireId: string, motif: string) => void;
}) {
  const [destinataireId, setDestinataireId] = useState('');
  const [motif, setMotif] = useState('');
  const [utilisateurs, setUtilisateurs] = useState<UtilisateurAnnuaire[]>([]);
  const [chargement, setChargement] = useState(false);
  const valide = !!destinataireId && motif.trim().length >= 10;

  // Réinitialisation à l'ouverture (et si la cible change dialogue ouvert) —
  // même pattern « ajustement du state pendant le rendu » que DialogRejet.
  const [etatPrecedent, setEtatPrecedent] = useState({ ouvert, cible });
  if (ouvert !== etatPrecedent.ouvert || cible !== etatPrecedent.cible) {
    setEtatPrecedent({ ouvert, cible });
    if (ouvert) {
      setDestinataireId('');
      setMotif('');
      setChargement(true);
    }
  }

  useEffect(() => {
    if (!ouvert) return;
    // Annuaire par service cible : TECHNIQUE (gestionnaire de portefeuille),
    // SANTE (directeur médical) — la réorientation DCI accepte les deux
    // services (directeur médical OU gestionnaire de portefeuille).
    const roles = cible === 'RETOURNE_GESTIONNAIRE'
      ? ['TECHNIQUE']
      : cible === 'RETOURNE_DIRECTEUR_MEDICAL'
      ? ['SANTE']
      : ['TECHNIQUE', 'SANTE'];
    Promise.all(roles.map((r) =>
      fetch(`/api/annuaire?role=${r}`)
        .then((res) => (res.ok ? res.json() : { utilisateurs: [] }))
        .catch(() => ({ utilisateurs: [] })),
    ))
      .then((reponses) =>
        setUtilisateurs(reponses.flatMap((d) => (Array.isArray(d.utilisateurs) ? d.utilisateurs : []))),
      )
      .catch(() => toast.error('Annuaire indisponible', { description: 'Impossible de charger les destinataires.' }))
      .finally(() => setChargement(false));
  }, [ouvert, cible]);

  const estGestionnaire = cible === 'RETOURNE_GESTIONNAIRE';
  const estDci = cible === 'TRANSMIS_DCI_COMPTA';
  const titre = estDci
    ? 'Transmettre à la DCI'
    : estGestionnaire
    ? 'Retour au gestionnaire de portefeuille'
    : 'Retour au directeur médical';

  return (
    <Dialog open={ouvert} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            {estDci
              ? <ArrowRightLeft className="h-4 w-4 text-indigo-600" />
              : <Undo2 className="h-4 w-4 text-violet-600" />}
            {titre}
          </DialogTitle>
          <DialogDescription>
            {estDci
              ? 'Le dossier est réorienté vers la DCI — destinataire nommé (directeur médical ou gestionnaire de portefeuille). Il ne sera plus modifiable par la Comptabilité après transmission.'
              : estGestionnaire
              ? 'Le dossier revient au gestionnaire de portefeuille nommé (service Technique) pour correction ou informations complémentaires.'
              : 'Le dossier revient au directeur médical nommé (service Contrôle médical) pour avis ou décision complémentaire.'}{' '}
            Commentaire et destinataire sont obligatoires ; une notification lui est envoyée.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <Select value={destinataireId} onValueChange={setDestinataireId} disabled={chargement}>
            <SelectTrigger className="h-9 text-xs" aria-label={estDci ? 'Destinataire DCI' : 'Destinataire du retour'}>
              <SelectValue placeholder={chargement ? 'Chargement…' : (estDci ? 'Destinataire DCI' : 'Destinataire du retour')} />
            </SelectTrigger>
            <SelectContent>
              {utilisateurs.map((u) => (
                <SelectItem key={u.id} value={u.id} className="text-xs">
                  {u.nom} — {u.email}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Textarea
            value={motif}
            onChange={(e) => setMotif(e.target.value)}
            placeholder={estDci
              ? 'Motif de la réorientation vers la DCI (10 caractères minimum)'
              : 'Corrections attendues / informations complémentaires (10 caractères minimum)'}
            rows={4}
            aria-label={estDci ? 'Motif de la réorientation' : 'Motif du retour'}
          />
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="outline" size="sm" onClick={onClose}>Annuler</Button>
          <Button
            size="sm"
            disabled={!valide}
            onClick={() => onConfirm(destinataireId, motif.trim())}
          >
            {estDci ? 'Transmettre à la DCI' : 'Retourner le dossier'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Valeur sentinelle : transmission à TOUTE l'équipe médicale (sans affectation nominative). */
const SERVICE_SANTE = '__service__';

/**
 * Dialogue PASSAGE EN PAIEMENT — dérogation encadrée (arbitrage direction
 * 16/12/2026, option B). La voie normale (rapprochement ISA × Comptabilité
 * CONFIRMÉ) reste sans justification ; sans rapprochement confirmé, la
 * Comptabilité peut assumer une DÉROGATION justifiée (≥ 20 caractères) :
 * passage tracé dans l'historique et le journal d'audit avec la mention
 * « SANS rapprochement confirmé », dossier maintenu en liste d'attente de
 * rapprochement jusqu'au rattrapage, rapprochement toujours exigé avant PAYÉ.
 * Gardes serveur identiques (DEROGATION_JUSTIFICATION_INSUFFISANTE).
 */
export function DialogDerogationPaiement({
  ouvert, onClose, onConfirm,
}: {
  ouvert: boolean;
  onClose: () => void;
  /** Justification non vide (≥ 20 caractères) = dérogation ; null = voie normale. */
  onConfirm: (justificationDerogation: string | null) => void;
}) {
  const [justification, setJustification] = useState('');
  // Monté UNIQUEMENT quand la décision EN_PAIEMENT est ouverte (dossier-header) :
  // l'état démarre vierge à chaque ouverture — aucun effect de reset requis.
  const saisie = justification.trim();
  // Voie normale (justification vide) OU dérogation valable (≥ 20 caractères)
  // — toute longueur intermédiaire désactive le bouton pour éviter un refus
  // serveur évitable (DEROGATION_JUSTIFICATION_INSUFFISANTE).
  const voieNormale = saisie.length === 0;
  const derogationValable = saisie.length >= 20;
  const valide = voieNormale || derogationValable;

  return (
    <Dialog open={ouvert} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <Banknote className="h-4 w-4 text-emerald-600" />
            Passage en paiement
          </DialogTitle>
          <DialogDescription>
            La voie normale exige un rapprochement ISA × Comptabilité CONFIRMÉ :
            laissez la justification vide si le dossier en dispose. Sinon, une
            DÉROGATION encadrée est possible — justification écrite obligatoire
            (20 caractères minimum) : passage journalisé « SANS rapprochement
            confirmé », dossier maintenu en liste d&apos;attente de rapprochement
            jusqu&apos;au rattrapage, rapprochement toujours exigé avant le statut
            Payé.
          </DialogDescription>
        </DialogHeader>
        <Textarea
          value={justification}
          onChange={(e) => setJustification(e.target.value)}
          placeholder="Dérogation : motif vérifiable (imports ISA/SAGE en retard, urgence assumée…) — laisser vide si le rapprochement est confirmé"
          rows={4}
          aria-label="Justification de la dérogation sans rapprochement confirmé"
        />
        {!voieNormale && !derogationValable && (
          <p className="text-xs text-amber-700 dark:text-amber-300">
            Dérogation : {20 - saisie.length} caractère(s) supplémentaire(s) requis (20 minimum).
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="outline" size="sm" onClick={onClose}>Annuler</Button>
          <Button size="sm" disabled={!valide} onClick={() => onConfirm(derogationValable ? saisie : null)}>
            {derogationValable ? 'Passer en paiement (dérogation justifiée)' : 'Passer en paiement'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Dialogue AFFECTATION MÉDECIN-CONSEIL (refonte espaces de travail) — ouvert à
 * la transmission d'un dossier RECU vers l'analyse : l'accueil nomme le
 * médecin-conseil responsable du dossier (notification nominative) ou le
 * transmet à toute l'équipe (file du service, comportement historique des
 * dossiers non affectés). Gardes serveur identiques (rôle + transition).
 */
export function DialogAffectationSante({
  ouvert, onClose, onConfirm,
}: {
  ouvert: boolean;
  onClose: () => void;
  onConfirm: (santeAssigneeId: string | null) => void;
}) {
  const [medecinId, setMedecinId] = useState<string>(SERVICE_SANTE);
  const [utilisateurs, setUtilisateurs] = useState<UtilisateurAnnuaire[]>([]);
  const [chargement, setChargement] = useState(false);

  // Réinitialisation à l'ouverture — même pattern que DialogRejet / DialogRetour.
  const [ouvertPrecedent, setOuvertPrecedent] = useState(ouvert);
  if (ouvert !== ouvertPrecedent) {
    setOuvertPrecedent(ouvert);
    if (ouvert) {
      setMedecinId(SERVICE_SANTE);
      setChargement(true);
    }
  }

  useEffect(() => {
    if (!ouvert) return;
    fetch('/api/annuaire?role=SANTE')
      .then((r) => (r.ok ? r.json() : { utilisateurs: [] }))
      .then((d) => setUtilisateurs(Array.isArray(d.utilisateurs) ? d.utilisateurs : []))
      .catch(() => toast.error('Annuaire indisponible', { description: 'Impossible de charger les médecins-conseils.' }))
      .finally(() => setChargement(false));
  }, [ouvert]);

  return (
    <Dialog open={ouvert} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <Stethoscope className="h-4 w-4 text-sky-600" />
            Transmettre à l&apos;analyse médicale
          </DialogTitle>
          <DialogDescription>
            Nommez le médecin-conseil responsable du dossier : il seul le verra
            dans son espace de travail et recevra une notification d&apos;affectation.
            Sans affectation nominative, le dossier rejoint la file de toute
            l&apos;équipe médicale.
          </DialogDescription>
        </DialogHeader>
        <Select value={medecinId} onValueChange={setMedecinId} disabled={chargement}>
          <SelectTrigger className="h-9 text-xs" aria-label="Médecin-conseil affecté">
            <SelectValue placeholder={chargement ? 'Chargement…' : 'Médecin-conseil'} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={SERVICE_SANTE} className="text-xs">
              Toute l&apos;équipe médicale (sans affectation nominative)
            </SelectItem>
            {utilisateurs.map((u) => (
              <SelectItem key={u.id} value={u.id} className="text-xs">
                {u.nom} — {u.email}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="flex justify-end gap-2">
          <Button variant="outline" size="sm" onClick={onClose}>Annuler</Button>
          <Button
            size="sm"
            onClick={() => onConfirm(medecinId === SERVICE_SANTE ? null : medecinId)}
          >
            Transmettre le dossier
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
