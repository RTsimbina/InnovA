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
  // Suivi des anomalies (audit 16/12/2026 §10) — l'espace se présente comme un
  // onglet de la Table des Dossiers (?vue=dossiers&onglet=anomalies) ; le
  // module gouverne la visibilité de l'onglet ET l'API /api/anomalies.
  { key: 'anomalies', label: 'Suivi des anomalies', section: 'PILOTAGE' },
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
// Aucun module sans API n'est plafonné au-delà de MODIFICATION (l'effet est
// alors la visibilité du menu — ex. Aide & Prise en main).
//
// ─── SOURCE : « Matrice des accès par défaut — InnovA » du 14/12/2026 ────────
// Les plafonds sont ALIGNÉS sur la matrice finale (DG = Responsable de
// service ; permissions + portail réservés à l'ADMINISTRATEUR ; ia / chat /
// direction en CONSULTATION pour tous les non-admins ; kpi-collaborateurs en
// MODIFICATION pour tous les rôles internes ; pare-feu financier intact :
// comptabilite + reporting restent AUCUN pour SANTE, comptabilite AUCUN pour
// ACCUEIL, reporting AUCUN pour ACCUEIL et TECHNIQUE). La même table, calquée
// rôle par rôle, définit DEFAUTS_PAR_ROLE (permissions-utilisateur.ts) :
// l'héritage du rôle est exactement le périmètre Edge — la surcharge sert à
// RESTREINDRE un compte individuel, ou à ÉTENDRE « aide » pour un rôle de
// service (seule cellule où le plafond dépasse le défaut : les guides restent
// éditables par surcharge, modèle GuideAide).

const C: NiveauPermission = 'CONSULTATION';
const MOD: NiveauPermission = 'MODIFICATION';

/** Ligne complète d'un rôle de direction (DG = Responsable de service). */
const LIGNE_DIRECTION: Record<string, NiveauPermission> = {
  direction: C, dossiers: MOD, import: MOD, technique: MOD,
  anomalies: MOD, // suivi des anomalies à régulariser (audit 16/12/2026 §10)
  comptabilite: MOD, reporting: C, assures: MOD, prestataires: MOD,
  societes: MOD, sante: MOD,
  utilisateurs: MOD, // baseline Edge complète — écritures par défaut (matrice)
  permissions: 'AUCUN', // module réservé à l'ADMINISTRATEUR
  configuration: MOD, journal: MOD, 'kpi-collaborateurs': MOD,
  ia: C, chat: C,
  portail: 'AUCUN', // module réservé à l'ADMINISTRATEUR
  aide: MOD,
};

export const PLAFONDS_PAR_ROLE: Record<string, Record<string, NiveauPermission>> = {
  ADMINISTRATEUR: {}, // vide = ADMINISTRATION partout (branche par défaut)
  DIRECTION_GENERALE: { ...LIGNE_DIRECTION },
  RESPONSABLE_SERVICE: { ...LIGNE_DIRECTION },
  ACCUEIL: {
    import: MOD, dossiers: MOD, societes: MOD, sante: MOD,
    anomalies: MOD, // suivi des anomalies (audit 16/12/2026)
    direction: C, technique: C, assures: C, prestataires: C,
    ia: C, chat: C,
    aide: MOD, // extension par surcharge documentée (guides éditables — modèle GuideAide)
    'kpi-collaborateurs': MOD,
    comptabilite: 'AUCUN', reporting: 'AUCUN', utilisateurs: 'AUCUN',
    permissions: 'AUCUN', configuration: 'AUCUN', journal: 'AUCUN',
    portail: 'AUCUN',
  },
  TECHNIQUE: {
    technique: MOD, dossiers: MOD, assures: MOD, prestataires: MOD,
    anomalies: MOD, // suivi des anomalies (audit 16/12/2026)
    societes: MOD, sante: MOD,
    direction: C, comptabilite: C, import: C,
    ia: C, chat: C,
    aide: MOD, // extension par surcharge documentée (guides éditables — modèle GuideAide)
    'kpi-collaborateurs': MOD,
    reporting: 'AUCUN', utilisateurs: 'AUCUN',
    permissions: 'AUCUN', configuration: 'AUCUN', journal: 'AUCUN',
    portail: 'AUCUN',
  },
  COMPTABILITE: {
    comptabilite: MOD, reporting: MOD, dossiers: MOD, societes: MOD,
    anomalies: MOD, // suivi des anomalies (audit 16/12/2026)
    direction: C, technique: C, import: C, assures: C, prestataires: C, sante: C,
    ia: C, chat: C,
    aide: MOD, // extension par surcharge documentée (guides éditables — modèle GuideAide)
    'kpi-collaborateurs': MOD,
    utilisateurs: 'AUCUN', permissions: 'AUCUN',
    configuration: 'AUCUN', journal: 'AUCUN', portail: 'AUCUN',
  },
  SANTE: {
    sante: MOD, dossiers: MOD,
    anomalies: 'AUCUN', // hors périmètre de régularisation (audit 16/12/2026)
    assures: C, prestataires: C, societes: C, technique: C, import: C,
    ia: C, chat: C,
    aide: MOD, // extension par surcharge documentée (guides éditables — modèle GuideAide)
    'kpi-collaborateurs': MOD,
    direction: C,
    comptabilite: 'AUCUN', reporting: 'AUCUN', utilisateurs: 'AUCUN',
    permissions: 'AUCUN', configuration: 'AUCUN', journal: 'AUCUN',
    portail: 'AUCUN',
  },
};

/**
 * Plafond EFFECTIF d'un rôle sur un module : niveau maximal que le pare-feu
 * Edge autorisera, même si une surcharge plus haute est enregistrée.
 * Rôles inconnus / non listés → AUCUN (fail-closed).
 */
export function plafondRole(role: string, vue: string): NiveauPermission {
  if (role === 'ADMINISTRATEUR') return 'ADMINISTRATION';
  return PLAFONDS_PAR_ROLE[role]?.[vue] ?? 'AUCUN';
}

/**
 * Valide UNE surcharge demandée (fonction pure, partagée route ↔ tests) :
 *   - la clé doit être un module permissionnable connu (refus par défaut) ;
 *   - le niveau doit appartenir au référentiel des 4 niveaux ;
 *   - le niveau ne doit JAMAIS dépasser le plafond du rôle cible (§5 : une
 *     surcharge ne peut que restreindre le rôle ; « hors périmètre » refusé
 *     côté serveur, pas seulement désactivé dans l'éditeur).
 * Retourne null si la demande est recevable, sinon le message d'erreur 400.
 */
export function validerSurchargeDemandee(
  roleCible: string,
  vue: string,
  niveau: NiveauPermission | null,
): string | null {
  if (!estModulePermissionnable(vue)) {
    return `Module inconnu : ${vue}`;
  }
  if (niveau !== null && !NIVEAUX_PERMISSION.includes(niveau)) {
    return `Niveau invalide pour ${vue} : ${String(niveau)}`;
  }
  if (niveau !== null) {
    const plafond = plafondRole(roleCible, vue);
    if (ORDRE_NIVEAU[niveau] > ORDRE_NIVEAU[plafond]) {
      return `Niveau « ${niveau} » refusé pour « ${vue} » : il dépasse le périmètre du rôle ${roleCible} appliqué par le pare-feu (plafond : ${plafond}).`;
    }
  }
  return null;
}
