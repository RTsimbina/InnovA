/**
 * Validation pure du formulaire TP — Règlement Prestataire (refonte 2026-12).
 *
 * Règles de la spécification (§5) appliquées côté client, TOUJOURS en doublon
 * côté serveur (POST /api/dossiers) :
 *  - société (souscripteur), bénéficiaire(s) du règlement, prestataire,
 *    type de soins : obligatoires ;
 *  - structure de gestion conservée : 1..N factures individuelles sous un
 *    numéro TP UNIQUE généré côté serveur — chaque facture porte son numéro,
 *    sa date (facultative) et son montant ;
 *  - montant global = SOMME des factures (dérivé, jamais recopié) ;
 *  - numéro de facture unique DANS la saisie (insensible à la casse) ;
 *  - date de réception : jamais dans le futur ; date des soins : jamais dans
 *    le futur ni postérieure à la réception ; date de facture : jamais dans
 *    le futur.
 *
 * Fonction PURE : testable unitairement.
 */
import { parseMontantSaisie } from '@/lib/format-montant';

export interface FactureTpSaisie {
  numeroFacture: string;
  montant: string;
  dateFacture: string; // YYYY-MM-DD (facultative)
}

export type ModeFacturesTp = 'UNIQUE' | 'MULTIPLE';

export interface EtatTp {
  societeId: string;
  beneficiaire: string; // bénéficiaire(s) des soins — peut regrouper plusieurs bénéficiaires (texte)
  assureId: string;
  prestataireId: string;
  typeDossier: string;
  dateReceptionHeure: string; // datetime-local
  dateSoins: string; // YYYY-MM-DD (facultative)
  modeFactures: ModeFacturesTp;
  factures: FactureTpSaisie[];
}

export interface ResultatValidationTp {
  erreurs: Record<string, string>;
  messages: string[];
  valide: boolean;
}

export function validerFormulaireTp(
  etat: EtatTp,
  ctx: { aujourdhui: string; maintenantIso: string }
): ResultatValidationTp {
  const erreurs: Record<string, string> = {};

  if (!etat.societeId) {
    erreurs.societeId = 'La société (souscripteur) est obligatoire.';
  }
  if (!etat.beneficiaire.trim()) {
    erreurs.beneficiaire = 'Le bénéficiaire des soins est obligatoire (peut regrouper plusieurs bénéficiaires).';
  }
  if (!etat.prestataireId) {
    erreurs.prestataireId = 'Le prestataire est obligatoire : sélectionner une fiche du référentiel.';
  }
  if (!etat.typeDossier) {
    erreurs.typeDossier = 'Le type de soins est obligatoire.';
  }

  // Date et heure de réception (datetime-local) — jamais dans le futur.
  if (!etat.dateReceptionHeure) {
    erreurs.dateReceptionHeure = 'La date et l\u2019heure de réception sont obligatoires.';
  } else if (new Date(etat.dateReceptionHeure).getTime() > new Date(ctx.maintenantIso).getTime() + 60_000) {
    // Tolérance 1 minute (saisie pendant l'écoulement du temps) — même
    // discipline que la garde serveur (tolérance 24 h pour les fuseaux).
    erreurs.dateReceptionHeure = 'La date et l\u2019heure de réception ne peuvent pas être dans le futur.';
  }

  if (etat.dateSoins) {
    if (etat.dateSoins > ctx.aujourdhui) {
      erreurs.dateSoins = 'La date des soins ne peut pas être dans le futur.';
    } else if (etat.dateReceptionHeure && etat.dateSoins > etat.dateReceptionHeure.slice(0, 10)) {
      erreurs.dateSoins = 'La date des soins ne peut pas être postérieure à la réception.';
    }
  }

  // ─── Factures individuelles (1..N sous le numéro TP) ───────────────────────
  const factures = etat.factures;
  if (factures.length === 0) {
    erreurs.factures = 'Au moins une facture individuelle est requise sous le numéro TP.';
  }

  const numerosVus = new Map<string, number>();
  factures.forEach((facture, index) => {
    const numero = facture.numeroFacture.trim();
    if (!numero) {
      erreurs[`facture-${index}-numero`] = 'Numéro de facture obligatoire.';
    } else {
      const cle = numero.toLowerCase();
      if (numerosVus.has(cle)) {
        erreurs[`facture-${index}-numero`] =
          `Numéro « ${numero} » déjà utilisé (facture ${numerosVus.get(cle)! + 1}).`;
      } else {
        numerosVus.set(cle, index);
      }
    }

    const montant = parseMontantSaisie(facture.montant);
    if (facture.montant.trim() === '') {
      erreurs[`facture-${index}-montant`] = 'Montant obligatoire.';
    } else if (montant === null) {
      erreurs[`facture-${index}-montant`] = 'Format de montant invalide.';
    } else if (montant <= 0) {
      erreurs[`facture-${index}-montant`] = 'Le montant doit être strictement positif.';
    }

    if (facture.dateFacture && facture.dateFacture > ctx.aujourdhui) {
      erreurs[`facture-${index}-date`] = 'La date de facture ne peut pas être dans le futur.';
    }
  });

  const messages = Object.values(erreurs);
  return { erreurs, messages, valide: messages.length === 0 };
}

/** Somme arrondie des montants de factures — base du montant global du dossier. */
export function sommeFacturesTp(factures: FactureTpSaisie[]): number {
  const total = factures.reduce((somme, f) => {
    const montant = parseMontantSaisie(f.montant);
    return somme + (montant ?? 0);
  }, 0);
  return Math.round(total * 100) / 100;
}
