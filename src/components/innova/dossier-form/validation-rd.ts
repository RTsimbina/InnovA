/**
 * Validation pure du formulaire RD — Remboursement Assuré (refonte 2026-12).
 *
 * Règles de la spécification (§4) appliquées côté client pour un retour
 * immédiat, TOUJOURS en doublon côté serveur (POST /api/dossiers — les mêmes
 * contrôles existent dans la route) :
 *  - bénéficiaire, souscripteur, type de soins : obligatoires ;
 *  - montant réclamé : positif, format cohérent (parse strict) ;
 *  - date de demande : présente, jamais dans le futur ;
 *  - date des soins : jamais dans le futur, jamais POSTÉRIEURE à la demande ;
 *  - numéro de demande : NON SAISI (généré côté serveur — la saisie historique
 *    reste acceptée par l'API pour les imports).
 *
 * Fonction PURE (aucun import React) : testable unitairement, réutilisée par
 * le récapitulatif et la confirmation.
 */
import { parseMontantSaisie } from '@/lib/format-montant';

export interface EtatRd {
  beneficiaire: string;
  assureId: string;
  societeId: string;
  typeDossier: string;
  montant: string;
  dateDemande: string; // YYYY-MM-DD (préremplie à aujourd'hui)
  dateSoins: string; // YYYY-MM-DD (facultative)
}

export interface ResultatValidation {
  /** Erreurs par champ — clé ∈ 'beneficiaire' | 'societeId' | 'typeDossier' | 'montant' | 'dateDemande' | 'dateSoins'. */
  erreurs: Record<string, string>;
  /** Messages synthétiques pour le récapitulatif (même ordre que les champs). */
  messages: string[];
  valide: boolean;
}

export function validerFormulaireRd(etat: EtatRd, ctx: { aujourdhui: string }): ResultatValidation {
  const erreurs: Record<string, string> = {};

  if (!etat.beneficiaire.trim()) {
    erreurs.beneficiaire = 'Le bénéficiaire des soins est obligatoire.';
  }
  if (!etat.societeId) {
    erreurs.societeId = 'Le souscripteur (société) est obligatoire.';
  }
  if (!etat.typeDossier) {
    erreurs.typeDossier = 'Le type de soins est obligatoire.';
  }

  const montant = parseMontantSaisie(etat.montant);
  if (etat.montant.trim() === '') {
    erreurs.montant = 'Le montant réclamé est obligatoire.';
  } else if (montant === null) {
    erreurs.montant = 'Format de montant invalide — utiliser des chiffres (ex. 150 000).';
  } else if (montant <= 0) {
    erreurs.montant = 'Le montant réclamé doit être strictement positif.';
  }

  if (!etat.dateDemande) {
    erreurs.dateDemande = 'La date de demande est obligatoire.';
  } else if (etat.dateDemande > ctx.aujourdhui) {
    erreurs.dateDemande = 'La date de demande ne peut pas être dans le futur.';
  }

  if (etat.dateSoins) {
    if (etat.dateSoins > ctx.aujourdhui) {
      erreurs.dateSoins = 'La date des soins ne peut pas être dans le futur.';
    } else if (etat.dateDemande && etat.dateSoins > etat.dateDemande) {
      erreurs.dateSoins = 'La date des soins ne peut pas être postérieure à la date de demande.';
    }
  }

  const messages = Object.values(erreurs);
  return { erreurs, messages, valide: messages.length === 0 };
}
