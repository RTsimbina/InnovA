/**
 * contrats-permissions.ts — Permission SPÉCIFIQUE de création de contrats.
 * ────────────────────────────────────────────────────────────────────────────
 * RÈGLE MÉTIER n° 2 (matrice du 14/12/2026, arbitrage documenté) :
 *   « Une permission générale de modification sur le module Sociétés ne doit
 *    pas entraîner automatiquement toutes les permissions métier sur les
 *    contrats. La création de contrats doit être contrôlée par une permission
 *    spécifique. »
 *
 * Le module « societes » est en MODIFICATION pour COMPTABILITE (consultation
 * et modification des SOCIÉTÉS : fiche, référentiel) — cette permission ne
 * donne PAS le droit de CRÉER un CONTRAT. La création de contrats est un
 * acte réservé aux rôles de direction (ADMINISTRATEUR, DIRECTION_GENERALE,
 * RESPONSABLE_SERVICE).
 *
 * DISTINCTION DES PERMISSIONS (prompt Règle n° 2) :
 *   - Consulter les sociétés ............ module « societes » ≥ CONSULTATION
 *   - Modifier les informations d'une société  module « societes » ≥ MODIFICATION
 *   - CRÉER un contrat .................. cette permission SPÉCIFIQUE (ci-dessous)
 *   - Modifier un contrat ............... pare-feu Edge /api/contrats PUT
 *                                         (ADMIN, DG, RS — inchangé)
 *   - Supprimer ou désactiver un contrat  pare-feu Edge DELETE (ADMIN — inchangé)
 *
 * APPLICATION SERVEUR (double barrière indépendante) :
 *   1. Pare-feu Edge + checkAuth (api-permissions.ts, /api/contrats
 *      methods.POST) : COMPTABILITE est refusée AVANT l'entrée dans la route ;
 *   2. GARDE SPÉCIFIQUE dans la route POST /api/contrats (peutCreerContrat) :
 *      même si la liste générique du pare-feu était élargie un jour (ou si la
 *      matrice individuelle portait le module « societes » au-delà), la
 *      création d'un contrat resterait refusée à tout rôle hors liste —
 *      la permission générale de modification ne peut PAS autoriser cette
 *      action métier spécifique (aucun contournement par appel direct d'API).
 *
 * MODULE PUR (aucune dépendance) : importable côté route, tests et Edge.
 * ────────────────────────────────────────────────────────────────────────── */

/**
 * Rôles habilités à CRÉER un contrat — permission spécifique, distincte du
 * niveau du module « societes ». Matrice 14/12/2026 : la création reste aux
 * rôles de direction ; COMPTABILITE n'y figure PAS malgré son accès en
 * MODIFICATION au module Sociétés.
 */
export const ROLES_CREATION_CONTRATS: string[] = [
  'ADMINISTRATEUR',
  'DIRECTION_GENERALE',
  'RESPONSABLE_SERVICE',
];

/** La création de contrats est-elle permise à CE rôle ? (permission spécifique) */
export function peutCreerContrat(role: string | null | undefined): boolean {
  return !!role && ROLES_CREATION_CONTRATS.includes(role);
}

/**
 * Message 403 explicite de la garde serveur — il nomme la permission
 * spécifique (pas le module) : l'utilisateur comprend que l'action métier
 * « création de contrat » lui est refusée, indépendamment de son accès au
 * module Sociétés.
 */
export const ERREUR_CREATION_CONTRAT =
  'La création de contrats est réservée aux rôles de direction (Administrateur, Direction Générale, Responsable de service). ' +
  'Votre accès en modification au module Sociétés ne comprend pas cette action.';
