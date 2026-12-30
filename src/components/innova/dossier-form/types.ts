/**
 * Types et constantes du socle commun TP/RD (refonte 2026-12). Source unique
 * partagée par les hooks (use-referentiels, use-soumission-dossier), les
 * validations pures (validation-rd/tp) et les deux formulaires.
 */
import type { CalculResult } from './form-calcul-types';

export type { CalculResult } from './form-calcul-types';

// ─── Flux ───────────────────────────────────────────────────────────────────

export type FluxDossier = 'REMBOURSEMENT_ASSURE' | 'REGLEMENT_PRESTATAIRE';

// ─── Référentiels chargés ───────────────────────────────────────────────────

export interface SocieteOption {
  id: string;
  nom: string;
  actif?: boolean;
}

export interface GestionnaireOption {
  id: string;
  nom: string;
  service: string;
}

/** Assuré principal OU ayant droit — le référentiel traite les deux. */
export interface AssureOption {
  id: string;
  nom: string;
  prenom: string | null;
  nSS: string | null;
  matricule: string | null;
  societeId: string;
  nomSociete?: string | null;
  typeBeneficiaire?: string; // ASSURE | CONJOINT | ENFANT (label = ayants droit)
  assurePrincipalNom?: string | null;
  actif?: boolean;
}

export interface PrestataireOption {
  id: string;
  nom: string;
  type: string;
  actif?: boolean;
  statut?: string | null; // statut conventionnel (CONVENTIONNE / SUSPENDU)
  code?: string | null;
}

/** Contrat lu en lecture seule pour l'affichage (le modèle Dossier ne porte pas de contratId — audit). */
export interface ContratInfo {
  id: string;
  societeId: string;
  reference: string;
  statut: string;
  dateDebut: string;
  dateFin: string;
}

// ─── Justificatifs ──────────────────────────────────────────────────────────

export type { PieceJointe } from './socle/pieces-jointes';

// ─── Soumission ─────────────────────────────────────────────────────────────

/** Charge utile du POST /api/dossiers — un seul appel atomique (l'ancien
 *  POST + PATCH « champs additionnels » est supprimé : le schéma Zod accepte
 *  déjà tous les champs, l'écriture est atomique et un seul aller-retour). */
export interface ChargeUtileDossier {
  dateReception: string;
  societeId: string;
  beneficiaire: string;
  typeDossier: string;
  categorieDossier: FluxDossier;
  montantReclame: number;
  gestionnaireAccueilId?: string | null;
  assureId?: string | undefined;
  nSS?: string | undefined;
  prestataireId?: string | undefined;
  dateSoins?: string | undefined;
  observations?: string | undefined;
  factures?: { numeroFacture: string; montant: number; dateFacture?: string }[];
  nombrePiecesDeclare?: number | undefined;
  priorite?: 'NORMALE' | 'URGENTE';
  motifPriorite?: string | undefined;
}

/** Alerte NON bloquante renvoyée par le serveur (doublons potentiels). */
export interface AlerteSaisie {
  type: 'warning' | 'info';
  message: string;
}

export interface DossierCree {
  id: string;
  numeroDossier: string;
  numeroTP?: string | null;
  numeroDemande?: string | null;
}

// ─── Dates utilitaires ──────────────────────────────────────────────────────

/** Date du jour au format YYYY-MM-DD (fuseau local du navigateur). */
export function aujourdhuiIso(): string {
  return new Date().toISOString().split('T')[0];
}

/** Maintenant au format datetime-local (YYYY-MM-DDTHH:mm, fuseau local). */
export function maintenantDatetimeLocal(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
