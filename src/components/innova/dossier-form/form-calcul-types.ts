/**
 * Types du calcul du ticket modérateur (carte form-calcul) — extraits de
 * l'ancien types.ts (refonte TP/RD 2026-12) pour rester partagés sans tirer
 * les types de saisie. Le moteur réel est le service central
 * /api/technique/baremes — la carte n'AFFICHE jamais les montants demandés /
 * retenus / validés / payés d'autres étapes (spécification : « Ne pas
 * confondre montant demandé / retenu / validé / payé »).
 */

export interface PlafondAnnuelInfo {
  autorise: boolean;
  raison: string;
  message: string;
  details: {
    consommeActe?: number;
    plafondActe?: number;
    reliquatActe?: number;
    consommeGlobal?: number;
    plafondGlobal?: number;
    reliquatGlobal?: number;
    consommeIndividuel?: number;
    plafondIndividuel?: number;
    reliquatIndividuel?: number;
    nbActesIdentiques?: number;
    tauxCouverture?: number;
  };
  alertes: { type: string; message: string }[];
}

/** Barème renvoyé par l'API — plafond sérialisé en chaîne (Decimal Prisma). */
export interface BaremeInfo {
  prestation: string;
  tauxCouverture: number;
  plafond: number | string;
  description?: string | null;
  id?: string;
  version?: number;
}

/**
 * Réponse de POST /api/technique/baremes — alignée sur la structure RÉELLE
 * de l'API (audit 2026-12 §13) : le barème est un OBJET, plafondAtteint est
 * porté par `calcul`, et les montants proviennent du moteur centralisé
 * (partAssureur = prise en charge autorisée après plafond).
 */
export interface CalculResult {
  societe?: { id: string; nom: string };
  bareme: BaremeInfo | null;
  calcul: {
    montantReclame?: number;
    montantCouvert?: number | null;
    tauxCouverture?: number;
    priseEnChargeTheorique?: number | null;
    partContractuelleAssure?: number | null;
    partAssureur?: number | null;
    depassementPlafond?: number | null;
    montantRembourse: number | null;
    ticketModerateur: number | null;
    plafondAtteint?: boolean;
  };
  plafondAtteint?: boolean;
  explication: string;
  plafondAnnuel?: PlafondAnnuelInfo;
}
