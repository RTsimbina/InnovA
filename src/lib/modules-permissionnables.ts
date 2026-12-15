/**
 * modules-permissionnables.ts — Modules soumis à la matrice des accès (PUR).
 * ────────────────────────────────────────────────────────────────────────────
 * Liste canonique des modules (clés de vue) qui peuvent recevoir une
 * permission individuelle par utilisateur (4 niveaux) posée par
 * l'Administrateur système. Partagé par :
 *   - le serveur (src/lib/permissions-utilisateur.ts : validation, défauts) ;
 *   - l'éditeur de matrice (vue « Accès & Permissions », ADMINISTRATEUR) ;
 *   - la coque (src/app/page.tsx : filtrage des menus).
 *
 * MODULE PUR : aucun import Node (db, fs…), importable côté client ET Edge.
 * Les clés sont les mêmes que les vues de l'URL (/?vue=<clé>).
 * Les espaces personnels (profil, ma-performance) et les portails externes
 * (isolation par liaison serveur) ne sont PAS permissionnables : ils gardent
 * leur logique propre, hors matrice.
 */

export type NiveauPermission = 'AUCUN' | 'CONSULTATION' | 'MODIFICATION' | 'ADMINISTRATION';

/** Ordre croissant des niveaux : AUCUN < CONSULTATION < MODIFICATION < ADMINISTRATION. */
export const ORDRE_NIVEAU: Record<NiveauPermission, number> = {
  AUCUN: 0,
  CONSULTATION: 1,
  MODIFICATION: 2,
  ADMINISTRATION: 3,
};

/** Niveau supérieur ou égal (a >= b). */
export function niveauAuMoins(a: NiveauPermission, b: NiveauPermission): boolean {
  return ORDRE_NIVEAU[a] >= ORDRE_NIVEAU[b];
}

export const NIVEAUX_PERMISSION: NiveauPermission[] = ['AUCUN', 'CONSULTATION', 'MODIFICATION', 'ADMINISTRATION'];

/** Libellés du cahier des charges (§1.1 — quatre niveaux de permission). */
export const NIVEAU_LABELS: Record<NiveauPermission, string> = {
  AUCUN: 'Aucun accès',
  CONSULTATION: 'Consultation',
  MODIFICATION: 'Consultation et modification',
  ADMINISTRATION: 'Administration',
};

export interface ModulePermissionnable {
  /** Clé de vue canonique (paramètre d'URL ?vue=). */
  key: string;
  /** Libellé affiché (identique au menu de navigation). */
  label: string;
  /** Section du menu (pour grouper la matrice comme la navigation). */
  section: string;
}

/**
 * Les 18 modules permissionnables — mêmes clés et libellés que la navigation
 * (src/app/page.tsx allNavItems). Toute évolution du menu doit y être répercutée
 * (garanti par le test permissions-utilisateur.test.ts).
 */
export const MODULES_PERMISSIONNABLES: ModulePermissionnable[] = [
  { key: 'direction', label: 'Direction Générale', section: 'PILOTAGE' },
  { key: 'dossiers', label: 'Table des Dossiers', section: 'PILOTAGE' },
  { key: 'import', label: 'Accueil', section: 'TRAITEMENT' },
  { key: 'technique', label: 'Service Technique', section: 'TRAITEMENT' },
  { key: 'comptabilite', label: 'Comptabilité', section: 'TRAITEMENT' },
  { key: 'reporting', label: 'Reporting', section: 'FINANCE' },
  { key: 'assures', label: 'Assurés', section: 'GESTION' },
  { key: 'prestataires', label: 'Prestataires', section: 'GESTION' },
  { key: 'societes', label: 'Sociétés Client', section: 'GESTION' },
  { key: 'sante', label: 'Contrôle Santé', section: 'SANTE' },
  { key: 'utilisateurs', label: 'Gestion Utilisateurs', section: 'CONFIGURATION' },
  { key: 'permissions', label: 'Accès & Permissions', section: 'CONFIGURATION' },
  { key: 'configuration', label: 'Configuration Bots', section: 'CONFIGURATION' },
  { key: 'journal', label: 'Journal de Bord', section: 'CONFIGURATION' },
  { key: 'kpi-collaborateurs', label: 'KPI – Performance Collaborateurs', section: 'CONFIGURATION' },
  { key: 'ia', label: 'Intelligence IA', section: 'IA' },
  { key: 'chat', label: 'Assistant IA', section: 'IA' },
  { key: 'portail', label: 'Portail Client', section: 'CLIENT' },
  { key: 'aide', label: 'Aide & Prise en main', section: 'AIDE' },
];

/** Vérifie qu'une clé de vue est permissionnable. */
export function estModulePermissionnable(key: string): boolean {
  return MODULES_PERMISSIONNABLES.some(m => m.key === key);
}

// ─── Plafonds par rôle (honnêteté de l'éditeur) ──────────────────────────────
// Une surcharge ne peut JAMAIS accorder plus que ce que le pare-feu Edge
// (api-permissions) laisse passer pour le rôle : l'éditeur désactive les
// niveaux au-dessus du plafond avec un explicite « hors périmètre du rôle ».
// Depuis la matrice du 14/12/2026, plafond = MAX(défaut de rôle, capacité
// d'écriture Edge) : un plafond reste toujours ≥ au défaut hérité (l'éditeur
// ne présente jamais l'héritage comme « hors périmètre »). Les cellules où
// la matrice est plus large que le pare-feu se traduisent en visibilité de
// menu — toute écriture reste jugée par le pare-feu Edge (aucune surcharge
// ne contourne les règles de sécurité). Aucun module sans API n'est plafonné
// au-delà de MODIFICATION (l'effet est alors la visibilité du menu — ex.
// Aide & Prise en main).

const C: NiveauPermission = 'CONSULTATION';
const MOD: NiveauPermission = 'MODIFICATION';

export const PLAFONDS_PAR_ROLE: Record<string, Record<string, NiveauPermission>> = {
  ADMINISTRATEUR: {}, // vide = ADMINISTRATION partout (branche par défaut)
  DIRECTION_GENERALE: {
    direction: C, dossiers: MOD, import: MOD, technique: MOD, comptabilite: MOD,
    reporting: C, assures: MOD, prestataires: MOD, societes: MOD, sante: MOD,
    utilisateurs: 'ADMINISTRATION', // baseline Edge complète (écritures réelles)
    journal: MOD, 'kpi-collaborateurs': MOD, ia: C, chat: C,
    aide: MOD,
    permissions: 'AUCUN', configuration: MOD, portail: 'AUCUN',
  },
  // R2 = DG dans la matrice du 14/12/2026 — plafonds identiques, sauf
  // utilisateurs (le pare-feu Edge refuse R2 sur /api/utilisateurs : M =
  // visibilité de menu uniquement).
  RESPONSABLE_SERVICE: {
    direction: C, dossiers: MOD, import: MOD, technique: MOD, comptabilite: MOD,
    reporting: C, assures: MOD, prestataires: MOD, societes: MOD, sante: MOD,
    utilisateurs: MOD,
    journal: MOD, 'kpi-collaborateurs': MOD, ia: C, chat: C,
    aide: MOD,
    permissions: 'AUCUN', configuration: MOD, portail: 'AUCUN',
  },
  ACCUEIL: {
    import: MOD, dossiers: MOD, societes: MOD, sante: MOD,
    direction: C, technique: C, assures: C, prestataires: C,
    'kpi-collaborateurs': MOD,
    portail: C, ia: C, chat: C, aide: MOD,
    comptabilite: 'AUCUN', reporting: 'AUCUN', utilisateurs: 'AUCUN',
    permissions: 'AUCUN', configuration: 'AUCUN', journal: 'AUCUN',
  },
  TECHNIQUE: {
    technique: MOD, dossiers: MOD, assures: MOD, prestataires: MOD,
    societes: MOD, sante: MOD,
    direction: C, comptabilite: C, import: C, 'kpi-collaborateurs': MOD,
    portail: C, ia: C, chat: C, aide: MOD,
    reporting: 'AUCUN', utilisateurs: 'AUCUN',
    permissions: 'AUCUN', configuration: 'AUCUN', journal: 'AUCUN',
  },
  COMPTABILITE: {
    comptabilite: MOD, reporting: MOD, dossiers: MOD, societes: MOD,
    direction: C, technique: C, import: C, assures: C, prestataires: C, sante: C,
    'kpi-collaborateurs': MOD,
    portail: C, ia: C, chat: C, aide: MOD,
    utilisateurs: 'AUCUN', permissions: 'AUCUN',
    configuration: 'AUCUN', journal: 'AUCUN',
  },
  SANTE: {
    sante: MOD, dossiers: MOD,
    assures: C, prestataires: C, societes: C, technique: C,
    direction: C, import: C, 'kpi-collaborateurs': MOD,
    portail: C, ia: C, chat: C, aide: MOD,
    comptabilite: 'AUCUN',
    reporting: 'AUCUN', utilisateurs: 'AUCUN', permissions: 'AUCUN',
    configuration: 'AUCUN', journal: 'AUCUN',
  },
};

/**
 * Plafond EFFECTIF d'un rôle sur un module : niveau maximal proposable en
 * surcharge — max(défaut de rôle — matrice du 14/12/2026, capacité d'écriture
 * Edge). Une surcharge plus haute que le plafond est refusée par l'API même
 * si elle était enregistrée ; une surcharge sous le plafond ne contourne
 * JAMAIS le pare-feu Edge, qui reste la limite haute d'exécution.
 * Rôles inconnus / non listés → AUCUN (fail-closed).
 */
export function plafondRole(role: string, vue: string): NiveauPermission {
  if (role === 'ADMINISTRATEUR') return 'ADMINISTRATION';
  return PLAFONDS_PAR_ROLE[role]?.[vue] ?? 'AUCUN';
}
