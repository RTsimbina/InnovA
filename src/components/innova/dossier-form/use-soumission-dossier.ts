'use client';

/**
 * Hook de soumission du socle commun TP/RD (refonte 2026-12).
 *
 * Exigences de la spécification couvertes :
 *  - « Prévention des doubles soumissions » : garde par ref + bouton désactivé
 *    pendant tout le cycle (POST → uploads) ;
 *  - « Conservation des données saisies en cas d'erreur de validation » : en
 *    échec, l'état du formulaire n'est PAS réinitialisé — le hook renvoie
 *    l'erreur et l'appelant conserve la saisie ;
 *  - « Affichage d'un message de confirmation après création » : toast avec le
 *    numéro de dossier généré côté serveur ;
 *  - Un SEUL POST atomique (l'ancien POST + PATCH « champs additionnels » est
 *    supprimé — le schéma Zod accepte déjà tous les champs ; moins
 *    d'allers-retours, moins d'états partiels) ;
 *  - Upload des pièces APRÈS création (dossierId requis par /api/upload),
 *    échec d'un fichier non bloquant (comportement historique conservé).
 */
import { useCallback, useRef, useState } from 'react';
import { toast } from 'sonner';
import type { AlerteSaisie, ChargeUtileDossier, DossierCree } from './types';
import type { PieceJointe } from './socle/pieces-jointes';

export interface ResultatSoumission {
  ok: boolean;
  dossier?: DossierCree;
  /** Alertes NON bloquantes (doublons potentiels, plafonds à surveiller). */
  alertes?: AlerteSaisie[];
  messageErreur?: string;
}

export function useSoumissionDossier(options: { onSuccess?: (dossier: DossierCree) => void } = {}) {
  const [enCours, setEnCours] = useState(false);
  const [piecesEnUpload, setPiecesEnUpload] = useState<string[]>([]);
  // Garde anti-double soumission : un ref survit aux re-rendus.
  const soumissionEnCours = useRef(false);

  const soumettre = useCallback(
    async (
      charge: ChargeUtileDossier,
      pieces: PieceJointe[]
    ): Promise<ResultatSoumission> => {
      if (soumissionEnCours.current) {
        return { ok: false, messageErreur: 'Une soumission est déjà en cours.' };
      }
      soumissionEnCours.current = true;
      setEnCours(true);
      try {
        const res = await fetch('/api/dossiers', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(charge),
        });

        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          const message =
            err?.erreur ||
            (err?.plafondAtteint ? 'Plafond de couverture atteint' : 'Erreur lors de la création du dossier');
          // Données CONSERVÉES : aucun reset ici — le formulaire reste rempli.
          toast.error(message);
          return { ok: false, messageErreur: message };
        }

        const dossier = (await res.json()) as DossierCree & {
          plafondCheck?: { alertes?: { type: string; message: string }[] };
          alertes?: AlerteSaisie[];
        };

        // Alertes de plafond (avertissements non bloquants, flux historique).
        for (const alerte of dossier.plafondCheck?.alertes ?? []) {
          if (alerte.type === 'danger' || alerte.type === 'warning') {
            toast.warning(alerte.message);
          }
        }
        // Alertes TP/RD de doublons potentiels (non bloquantes).
        for (const alerte of dossier.alertes ?? []) {
          if (alerte.type === 'warning') toast.warning(alerte.message);
          else toast.info(alerte.message);
        }

        // Upload des pièces jointes — séquencé, échec unitaire non bloquant.
        if (pieces.length > 0) {
          setPiecesEnUpload(pieces.map(p => p.id));
          for (const piece of pieces) {
            try {
              const fd = new FormData();
              fd.append('file', piece.file);
              fd.append('dossierId', dossier.id);
              fd.append('type', piece.type);
              const resUpload = await fetch('/api/upload', { method: 'POST', body: fd });
              if (!resUpload.ok) {
                toast.warning(`Pièce « ${piece.file.name} » non enregistrée — à téléverser depuis le détail du dossier.`);
              }
            } catch {
              toast.warning(`Pièce « ${piece.file.name} » non enregistrée — à téléverser depuis le détail du dossier.`);
            }
            setPiecesEnUpload(prev => prev.filter(id => id !== piece.id));
          }
        }

        toast.success(`Dossier ${dossier.numeroDossier} créé avec succès`);
        options.onSuccess?.(dossier);
        return { ok: true, dossier, alertes: dossier.alertes };
      } catch {
        const message = 'Erreur réseau lors de la création du dossier';
        toast.error(message);
        return { ok: false, messageErreur: message };
      } finally {
        soumissionEnCours.current = false;
        setEnCours(false);
      }
    },
    [options]
  );

  return { soumettre, enCours, piecesEnUpload };
}
