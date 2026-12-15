/**
 * Types et constantes du formulaire de création de dossier (refactoring P2 —
 * extraits du monolithe dossier-form.tsx). Source unique partagée par le hook
 * use-dossier-form et les présentateurs des sections.
 */
import { MOYENS_PAIEMENT, CATEGORIES_DOSSIER, TYPES_JUSTIFICATIF, TYPE_JUSTIFICATIF_VALEURS } from '@/lib/referentiels';

export interface Societe { id: string; nom: string; }
export interface Gestionnaire { id: string; nom: string; service: string; }
export interface AssureOption { id: string; nom: string; prenom: string | null; nSS: string | null; matricule: string | null; societeId: string; }
export interface PrestataireOption { id: string; nom: string; type: string; actif?: boolean; }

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
    /** Décomposition du moteur central (calcul-remboursement). */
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

export interface UploadedFile { file: File; type: string; id: string; }

// Moyens de paiement / catégories / justificatifs — référentiels centraux
export const MOYENS = MOYENS_PAIEMENT.map((m) => ({ value: m.valeur, label: m.label }));

export const CATEGORIES = CATEGORIES_DOSSIER.map((c) => ({ value: c.valeur, label: c.label }));

export const JUSTIF_TYPES = TYPE_JUSTIFICATIF_VALEURS;
export const JUSTIF_LABELS: Record<string, string> = Object.fromEntries(
  TYPES_JUSTIFICATIF.map((t) => [t.valeur, t.label])
);

/**
 * Format Ariary défensif (audit 2026-12 §13) : valeurs nulles, absentes ou
 * non numériques (ex : Decimal sérialisé en chaîne) sont gérées sans lever —
 * un montant indisponible affiche « — » au lieu de casser la page.
 */
export function formatAr(amount: number | string | null | undefined): string {
  const n = typeof amount === 'string' ? Number(amount) : amount;
  if (n == null || typeof n !== 'number' || !Number.isFinite(n)) return '—';
  return n.toLocaleString('fr-FR') + ' Ar';
}
