/**
 * permissions-utilisateur.ts — Matrice d'accès par utilisateur (serveur).
 * ────────────────────────────────────────────────────────────────────────────
 * Formalisation des DEUX NIVEAUX D'ADMINISTRATION (cahier des charges) :
 *   - ADMINISTRATEUR : administration technique et fonctionnelle globale ;
 *   - DIRECTION_GENERALE : vision transversale (+ aide éditable).
 *
 * DEFAUTS_PAR_ROLE matérialise la « Matrice des accès par défaut — InnovA »
 * du 14/12/2026 : 7 rôles internes × 19 modules, tables EXPLICITES ET
 * COMPLÈTES. En l'absence de surcharge individuelle, un compte hérite du
 * niveau posé pour son rôle (niveauDefautRole).
 *
 * Chaque utilisateur interne peut recevoir, module par module, un NIVEAU :
 *   AUCUN (vue masquée) < CONSULTATION < MODIFICATION < ADMINISTRATION.
 * Absence de surcharge = héritage du RÔLE (niveauDefautRole).
 *
 * APPLICATION SERVEUR (règle 5 du cahier) : la couche est branchée dans
 * src/lib/authorize.ts (routes qui appellent checkAuth) — le middleware Edge
 * conserve sa garde de rôle (readOnly DG), la matrice raffine ensuite :
 *   - RESTRICTION : AUCUN ou CONSULTATION retirent des droits que le rôle
 *     aurait eus (retrait immédiat — cache invalidé à l'écriture) ;
 *   - EXTENSION : uniquement là où le Edge laisse passer le rôle (ex. DG sur
 *     /api/utilisateurs, posé en baseline complète) — jamais de contournement
 *     des gardes Edge pour les autres rôles.
 *
 * Journalisation : chaque écriture passe par logAuditOperation (Journal de
 * Bord). Ce module porte la logique et l'accès Prisma ; les constantes pures
 * vivent dans modules-permissionnables.ts (client-safe).
 * ────────────────────────────────────────────────────────────────────────── */

import { db } from './db';
import type { NiveauPermission } from './modules-permissionnables';
import { ORDRE_NIVEAU, niveauAuMoins } from './modules-permissionnables';

export type { NiveauPermission };

// ─── Défauts par rôle (héritage) ─────────────────────────────────────────────
// TABLE DE VÉRITÉ = « Matrice des accès par défaut — InnovA » du 14/12/2026 :
// 7 rôles internes × 19 modules, tables EXPLICITES ET COMPLÈTES (aucun module
// implicite). Conventions de la matrice :
//   — → AUCUN · C → CONSULTATION · M → MODIFICATION · ADM → ADMINISTRATION.
//
// INVARIANT (testé dans permissions-utilisateur.test.ts) : un défaut ne peut
// JAMAIS être INFÉRIEUR à ce que la baseline Edge (API_PERMISSIONS) laisse
// passer pour ce rôle sur ce module — sinon un compte existant perdrait
// l'accès à une API qui lui est ouverte aujourd'hui. Les cellules où la
// matrice est PLUS LARGE que le pare-feu (ex. direction pour ACCUEIL/SANTÉ,
// configuration pour DG/R2) se traduisent en VISIBILITÉ DE MENU : toute
// écriture reste jugée par le pare-feu Edge, qui demeure la limite haute.

const TOUS: NiveauPermission = 'ADMINISTRATION';
const AUCUN: NiveauPermission = 'AUCUN';
const C: NiveauPermission = 'CONSULTATION';
const M: NiveauPermission = 'MODIFICATION';

/** Niveau par défaut pour un rôle × module (matrice du 14/12/2026). */
export function niveauDefautRole(role: string, vue: string): NiveauPermission {
  const defauts = DEFAUTS_PAR_ROLE[role];
  return defauts?.[vue] ?? 'AUCUN';
}

const DEFAUTS_PAR_ROLE: Record<string, Record<string, NiveauPermission>> = {
  // ─── Administrateur système : administration complète (colonne ADM) ──────
  ADMINISTRATEUR: {
    direction: TOUS,
    dossiers: TOUS,
    import: TOUS,
    technique: TOUS,
    comptabilite: TOUS,
    reporting: TOUS,
    assures: TOUS,
    prestataires: TOUS,
    societes: TOUS,
    sante: TOUS,
    utilisateurs: TOUS,
    permissions: TOUS,
    configuration: TOUS,
    journal: TOUS,
    'kpi-collaborateurs': TOUS,
    ia: TOUS,
    chat: TOUS,
    portail: TOUS,
    aide: TOUS,
  },
  // ─── Direction Générale ≡ Responsable de service (colonnes identiques) ───
  // Matrice 14/12/2026 : les deux rôles partagent EXACTEMENT les mêmes
  // défauts. R2 conserve en outre son périmètre KPI forcé côté serveur
  // (serviceResponsable — scopage des routes /api/kpi/*, fail-closed) et sa
  // garde de dispatching (serviceResponsable === 'TECHNIQUE').
  // permissions / portail : ADMIN seul · ia / chat / direction : lecture ·
  // kpi-collaborateurs : M pour tous · aide : M (guides éditables).
  DIRECTION_GENERALE: {
    direction: C,
    dossiers: M,
    import: M,
    technique: M,
    comptabilite: M,
    reporting: C,
    assures: M,
    prestataires: M,
    societes: M,
    sante: M,
    utilisateurs: M, // baseline Edge /api/utilisateurs complète (DG) : écritures réelles
    permissions: AUCUN,
    configuration: M, // visibilité de menu — pare-feu bots réservé à l'ADMIN
    journal: M,
    'kpi-collaborateurs': M,
    ia: C,
    chat: C,
    portail: AUCUN,
    aide: M,
  },
  RESPONSABLE_SERVICE: {
    direction: C,
    dossiers: M,
    import: M,
    technique: M,
    comptabilite: M,
    reporting: C,
    assures: M,
    prestataires: M,
    societes: M,
    sante: M,
    utilisateurs: M,
    permissions: AUCUN,
    configuration: M,
    journal: M,
    'kpi-collaborateurs': M,
    ia: C,
    chat: C,
    portail: AUCUN,
    aide: M,
  },
  // ─── Accueil ──────────────────────────────────────────────────────────────
  ACCUEIL: {
    direction: C,
    dossiers: M,
    import: M,
    technique: C,
    comptabilite: AUCUN,
    reporting: AUCUN,
    assures: C,
    prestataires: C,
    societes: M,
    sante: M, // simulateur d'acte (POST baseline)
    utilisateurs: AUCUN,
    permissions: AUCUN,
    configuration: AUCUN,
    journal: AUCUN,
    'kpi-collaborateurs': M,
    ia: C,
    chat: C,
    portail: AUCUN,
    aide: C,
  },
  // ─── Service Technique ────────────────────────────────────────────────────
  TECHNIQUE: {
    direction: C,
    dossiers: M,
    import: C,
    technique: M,
    comptabilite: C, // rapprochement ISA × Compta en lecture (baseline)
    reporting: AUCUN,
    assures: M,
    prestataires: M,
    societes: M,
    sante: M,
    utilisateurs: AUCUN,
    permissions: AUCUN,
    configuration: AUCUN,
    journal: AUCUN,
    'kpi-collaborateurs': M,
    ia: C,
    chat: C,
    portail: AUCUN,
    aide: C,
  },
  // ─── Comptabilité ─────────────────────────────────────────────────────────
  COMPTABILITE: {
    direction: C,
    dossiers: M,
    import: C,
    technique: C,
    comptabilite: M,
    reporting: M,
    assures: C,
    prestataires: C,
    societes: M,
    sante: C,
    utilisateurs: AUCUN,
    permissions: AUCUN,
    configuration: AUCUN,
    journal: AUCUN,
    'kpi-collaborateurs': M,
    ia: C,
    chat: C,
    portail: AUCUN,
    aide: C,
  },
  // ─── Contrôle Santé ───────────────────────────────────────────────────────
  // Vues financières (comptabilite / reporting) : AUCUN — pare-feu financier
  // maintenu (règle stricte api-permissions, testé).
  SANTE: {
    direction: C,
    dossiers: M, // PATCH limité au contrôle médical (garde applicative A-03/R3)
    import: C,
    technique: C,
    comptabilite: AUCUN,
    reporting: AUCUN,
    assures: C,
    prestataires: C,
    societes: C,
    sante: M,
    utilisateurs: AUCUN,
    permissions: AUCUN,
    configuration: AUCUN,
    journal: AUCUN,
    'kpi-collaborateurs': M,
    ia: C,
    chat: C,
    portail: AUCUN,
    aide: C,
  },
};

// ─── Routes hors matrice ─────────────────────────────────────────────────────

/**
 * Préfixes EXCLUS de la matrice : espaces personnels, portails externes
 * (isolation par liaison serveur — règle 8), infrastructure et utilitaires.
 * Le niveau requis n'y est pas évalué : la garde de rôle Edge + l'isolation
 * applicative restent les seules règles (comportement inchangé).
 */
const ROUTES_HORS_MATRICE = [
  '/api/auth',
  '/api/webhook',
  '/api/cron',
  '/api/health',
  '/api/setup',
  '/api/session',
  '/api/profil',
  '/api/permissions',
  // Famille /api/portail* : /api/portail sert de moteur de recherche de
  // dossiers partagé (vue portail + chatbot) pour les rôles internes
  // habilités au Edge ; /api/portail-client et /api/portail-prestataire
  // relèvent de l'isolation par liaison serveur (règle 8). Le MODULE
  // « portail » reste gouverné par la matrice pour la VISIBILITÉ DU MENU
  // uniquement (défaut : ADMIN seul — matrice du 14/12/2026) : la garde de
  // rôle Edge (API_PERMISSIONS) + l'isolation applicative s'appliquent.
  '/api/portail',
  '/api/kpi/ma-performance',
  '/api/mail/send',
  '/api/mail/process',
  '/api/sante/verifier-assure',
] as const;

// ─── Rôles concernés par la matrice ──────────────────────────────────────────

/**
 * Rôles EXTERNES : hors matrice — leur périmètre est régi par l'isolation de
 * données côté serveur (liaison par e-mail : règle 8 du cahier). La matrice
 * ne doit JAMAIS les évaluer (leurs défauts ne sont pas définis : toute
 * évaluation les priverait d'API légitimes comme /api/dossiers ou /api/contrats).
 */
const ROLES_EXTERNES = new Set(['PORTAIL_CLIENT', 'CONTACT_ENTREPRISE', 'PRESTATAIRE']);

/** Un rôle interne est soumis à la matrice ; les rôles externes l'contournent. */
export function roleSoumisMatrice(role: string): boolean {
  return !ROLES_EXTERNES.has(role);
}

// ─── Route → module ──────────────────────────────────────────────────────────

/**
 * Préfixe de route API → module de la matrice (préfixe le PLUS LONG gagnant,
 * même convention que matchPermission). null = hors matrice.
 */
const ROUTE_VUES: Array<{ prefixe: string; vue: string }> = [
  { prefixe: '/api/dossiers', vue: 'dossiers' },
  { prefixe: '/api/dic', vue: 'dossiers' },
  { prefixe: '/api/upload', vue: 'dossiers' },
  { prefixe: '/api/alertes', vue: 'dossiers' },
  { prefixe: '/api/import', vue: 'import' },
  { prefixe: '/api/email-mensuel', vue: 'import' },
  { prefixe: '/api/kpis', vue: 'direction' },
  { prefixe: '/api/technique', vue: 'technique' },
  { prefixe: '/api/baremes', vue: 'technique' },
  { prefixe: '/api/comptabilite', vue: 'comptabilite' },
  { prefixe: '/api/appels-fonds', vue: 'comptabilite' },
  { prefixe: '/api/contrats', vue: 'societes' },
  { prefixe: '/api/assures', vue: 'assures' },
  { prefixe: '/api/prestataires', vue: 'prestataires' },
  { prefixe: '/api/societes', vue: 'societes' },
  { prefixe: '/api/entreprises', vue: 'societes' },
  { prefixe: '/api/entreprise-contacts', vue: 'societes' },
  { prefixe: '/api/sante', vue: 'sante' },
  { prefixe: '/api/controle-medical', vue: 'sante' },
  { prefixe: '/api/kpi/objectifs', vue: 'kpi-collaborateurs' },
  { prefixe: '/api/kpi/seuils', vue: 'kpi-collaborateurs' },
  { prefixe: '/api/kpi', vue: 'kpi-collaborateurs' },
  { prefixe: '/api/ia', vue: 'ia' },
  { prefixe: '/api/assistant', vue: 'chat' },
  { prefixe: '/api/aide', vue: 'aide' },
  { prefixe: '/api/utilisateurs', vue: 'utilisateurs' },
  { prefixe: '/api/historique-parametres', vue: 'journal' },
  { prefixe: '/api/bot-messages', vue: 'configuration' },
  { prefixe: '/api/bot-status', vue: 'configuration' },
  { prefixe: '/api/email-config', vue: 'configuration' },
  { prefixe: '/api/mail/dns-check', vue: 'configuration' },
  { prefixe: '/api/mail', vue: 'configuration' },
];

/** Résout le module d'une route API ; null si hors matrice. */
export function vueDeRoute(pathname: string): string | null {
  if (ROUTES_HORS_MATRICE.some(p => pathname.startsWith(p))) return null;
  let vue: string | null = null;
  let longueur = 0;
  for (const { prefixe, vue: v } of ROUTE_VUES) {
    if (pathname.startsWith(prefixe) && prefixe.length > longueur) {
      vue = v;
      longueur = prefixe.length;
    }
  }
  return vue;
}

// ─── Niveau requis par route × méthode ───────────────────────────────────────

/**
 * Routes de PARAMÉTRAGE : elles exigent le niveau ADMINISTRATION (elles
 * « gèrent les paramètres et fonctionnalités » du module — définition du
 * cahier). En lecture elles restent CONSULTATION quand le module est
 * consultable (journal), ADMINISTRATION pour la configuration des bots.
 */
const ROUTES_ADMINISTRATION: Record<string, { lecture: NiveauPermission; ecriture: NiveauPermission }> = {
  '/api/kpi/objectifs': { lecture: C, ecriture: 'ADMINISTRATION' },
  '/api/kpi/seuils': { lecture: C, ecriture: 'ADMINISTRATION' },
  '/api/bot-messages': { lecture: 'ADMINISTRATION', ecriture: 'ADMINISTRATION' },
  '/api/bot-status': { lecture: 'ADMINISTRATION', ecriture: 'ADMINISTRATION' },
  '/api/email-config': { lecture: 'ADMINISTRATION', ecriture: 'ADMINISTRATION' },
  '/api/mail/dns-check': { lecture: 'ADMINISTRATION', ecriture: 'ADMINISTRATION' },
  '/api/mail': { lecture: 'ADMINISTRATION', ecriture: 'ADMINISTRATION' },
  '/api/historique-parametres': { lecture: C, ecriture: 'ADMINISTRATION' },
};

/**
 * Niveau requis pour une route × méthode :
 *   GET → CONSULTATION ; écritures → MODIFICATION ; paramétrage → selon la
 *   table ci-dessus (ADMINISTRATION). null = hors matrice (pas d'exigence).
 */
export function niveauRequis(pathname: string, method: string): NiveauPermission | null {
  const vue = vueDeRoute(pathname);
  if (!vue) return null;
  const methode = method.toUpperCase();
  const estLecture = methode === 'GET' || methode === 'HEAD';

  // Exception : routes conversationnelles (POST ≡ lecture — voir ci-dessus)
  if (EXCEPTIONS_LECTURE.some(e => pathname.startsWith(e.prefixe))) return C;

  let regle: { lecture: NiveauPermission; ecriture: NiveauPermission } | undefined;
  let longueur = 0;
  for (const prefixe of Object.keys(ROUTES_ADMINISTRATION)) {
    if (pathname.startsWith(prefixe) && prefixe.length > longueur) {
      regle = ROUTES_ADMINISTRATION[prefixe];
      longueur = prefixe.length;
    }
  }
  if (regle) return estLecture ? regle.lecture : regle.ecriture;
  return estLecture ? C : M;
}

/**
 * Exceptions conversationnelles : POST ≡ lecture (envoi d'une question à
 * l'assistant) — le niveau CONSULTATION suffit (DG incluse), AUCUN bloque.
 * (La recherche du portail est hors matrice — voir ROUTES_HORS_MATRICE.)
 */
const EXCEPTIONS_LECTURE: Array<{ prefixe: string }> = [
  { prefixe: '/api/assistant' },
];

// ─── Cache TTL (révocation quasi immédiate, sans requête par appel) ──────────

const TTL_MS = 15_000;
const cache = new Map<string, { niveaux: Record<string, NiveauPermission>; expire: number }>();

/** Invalide le cache d'un utilisateur (après écriture) ou tout le cache. */
export function invaliderCachePermissions(utilisateurId?: string): void {
  if (utilisateurId) cache.delete(utilisateurId);
  else cache.clear();
}

async function niveauxSurcharge(utilisateurId: string): Promise<Record<string, NiveauPermission>> {
  const enCache = cache.get(utilisateurId);
  if (enCache && enCache.expire > Date.now()) return enCache.niveaux;
  const lignes = await db.permissionUtilisateur.findMany({
    where: { utilisateurId },
    select: { vue: true, niveau: true },
  });
  const niveaux: Record<string, NiveauPermission> = {};
  for (const l of lignes) niveaux[l.vue] = l.niveau as NiveauPermission;
  cache.set(utilisateurId, { niveaux, expire: Date.now() + TTL_MS });
  return niveaux;
}

// ─── Décision d'accès (branchée dans authorize.ts) ───────────────────────────

export interface VerdictSurcharge {
  /** true = requête autorisée par la matrice (ou hors matrice). */
  ok: boolean;
  /** Message d'erreur 403 si refus. */
  erreur?: string;
  /** true si la décision vient d'une surcharge explicite (traçabilité). */
  surcharge: boolean;
}

/**
 * Vérifie la matrice pour un utilisateur interne sur une route.
 * @param role rôle du JWT (le rôle reste la base — la matrice raffine)
 * @param utilisateurId identifiant réel du compte (JWT signé, jamais un header)
 */
export async function verifierPermissionUtilisateur(
  pathname: string,
  method: string,
  role: string,
  utilisateurId: string,
): Promise<VerdictSurcharge> {
  // Rôles externes : hors matrice — isolation serveur inchangée (règle 8).
  if (!roleSoumisMatrice(role)) return { ok: true, surcharge: false };

  const vue = vueDeRoute(pathname);
  if (!vue) return { ok: true, surcharge: false };

  const requis = niveauRequis(pathname, method);
  if (!requis) return { ok: true, surcharge: false };

  const surcharges = await niveauxSurcharge(utilisateurId);
  const surcharge = surcharges[vue];
  const effectif: NiveauPermission = surcharge ?? niveauDefautRole(role, vue);

  if (niveauAuMoins(effectif, requis)) return { ok: true, surcharge: Boolean(surcharge) };

  return {
    ok: false,
    surcharge: Boolean(surcharge),
    erreur:
      surcharge === 'AUCUN'
        ? `Accès retiré : le module « ${vue} » n'est pas accessible à ce compte (matrice des accès).`
        : `Accès refusé : ce compte dispose du niveau « ${effectif} » sur le module « ${vue} » — l'action demandée exige « ${requis} ».`,
  };
}

// ─── Niveaux effectifs (menus + éditeur) ─────────────────────────────────────

/** Niveaux EFFECTIFS d'un utilisateur (défauts de rôle + surcharges). */
export async function niveauxEffectifs(role: string, utilisateurId: string): Promise<Record<string, NiveauPermission>> {
  const surcharges = await niveauxSurcharge(utilisateurId);
  const effectifs: Record<string, NiveauPermission> = {};
  for (const vue of Object.keys(DEFAUTS_PAR_ROLE[role] ?? {})) {
    effectifs[vue] = niveauDefautRole(role, vue);
  }
  for (const [vue, niveau] of Object.entries(surcharges)) {
    effectifs[vue] = niveau;
  }
  return effectifs;
}

// ─── Écriture (Administrateur système) ───────────────────────────────────────

export interface ResultatSauvegarde {
  ok: boolean;
  erreur?: string;
  effectifs?: Record<string, NiveauPermission>;
}

/**
 * Pose / retire les surcharges d'un utilisateur. `null` = retour à l'héritage
 * du rôle (ligne supprimée). Les changements sont journalisés via
 * logAuditOperation (import paresseux pour éviter tout cycle).
 */
export async function sauvegarderPermissions(
  utilisateurId: string,
  roleCible: string,
  permissions: Record<string, NiveauPermission | null>,
  accordePar: { id: string; nom: string; role: string },
  request?: Request,
): Promise<ResultatSauvegarde> {
  const { logAuditOperation } = await import('./audit-log');

  const avant = await niveauxEffectifs(roleCible, utilisateurId);
  const anciennesSurcharges = await db.permissionUtilisateur.findMany({
    where: { utilisateurId },
    select: { vue: true, niveau: true },
  });

  for (const [vue, niveau] of Object.entries(permissions)) {
    if (niveau === null) {
      await db.permissionUtilisateur.deleteMany({ where: { utilisateurId, vue } });
    } else {
      await db.permissionUtilisateur.upsert({
        where: { utilisateurId_vue: { utilisateurId, vue } },
        create: { utilisateurId, vue, niveau, accordeParId: accordePar.id },
        update: { niveau, accordeParId: accordePar.id },
      });
    }
  }

  invaliderCachePermissions(utilisateurId);
  const apres = await niveauxEffectifs(roleCible, utilisateurId);

  // Traçabilité (règle 6) : l'ancien/nouvel état COMPLET est journalisé ;
  // diffFields produit une ligne par module réellement modifié.
  await logAuditOperation({
    entite: 'Utilisateur',
    entiteId: utilisateurId,
    action: 'MODIFICATION',
    ancien: avant,
    nouveau: apres,
    modifiePar: accordePar.nom,
    modifieParId: accordePar.id,
    roleUtilisateur: accordePar.role,
    module: 'Accès & Permissions',
    objet: 'Matrice des accès',
    request,
  });

  return { ok: true, effectifs: apres };
}
