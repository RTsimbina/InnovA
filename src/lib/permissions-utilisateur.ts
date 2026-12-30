/**
 * permissions-utilisateur.ts — Matrice d'accès par utilisateur (serveur).
 * ────────────────────────────────────────────────────────────────────────────
 * Formalisation des DEUX NIVEAUX D'ADMINISTRATION (cahier des charges) :
 *   - ADMINISTRATEUR : administration technique et fonctionnelle globale ;
 *   - DIRECTION_GENERALE : vision transversale en consultation (+ aide éditable).
 *
 * Chaque utilisateur interne peut recevoir, module par module, un NIVEAU :
 *   AUCUN (vue masquée) < CONSULTATION < MODIFICATION < ADMINISTRATION.
 * Absence de surcharge = héritage du RÔLE (niveauDefautRole) : aucun
 * changement de comportement pour les comptes existants.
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
import { MODULES_PERMISSIONNABLES, ORDRE_NIVEAU, niveauAuMoins, plafondRole } from './modules-permissionnables';

export type { NiveauPermission };

// ─── Défauts par rôle (héritage) ─────────────────────────────────────────────
// TABLE DE VÉRITÉ — « Matrice des accès par défaut — InnovA » du 14/12/2026.
// Formalisation EXPLICITE du niveau hérité du rôle en l'absence de surcharge :
// chaque rôle interne porte les 19 modules (registre COMPLET — aucun module
// implicite). L'entrée est aussi le plafond Edge du rôle (modules-
// permissionnables.ts, PLAFONDS_PAR_ROLE — invariant testé) : l'héritage est
// exactement le périmètre du pare-feu, et la surcharge ne sert qu'à
// RESTREINDRE un compte individuel (ou étendre /api/aide pour les rôles de
// service). Un défaut ne peut JAMAIS être INFÉRIEUR à ce que la baseline Edge
// autorise pour ce rôle sur ce module (sinon un compte existant perdrait
// l'accès à une API qui lui est ouverte aujourd'hui).

const TOUS: NiveauPermission = 'ADMINISTRATION';
const C: NiveauPermission = 'CONSULTATION';
const M: NiveauPermission = 'MODIFICATION';
const N: NiveauPermission = 'AUCUN';

/** Niveau par défaut pour un rôle × module. 'AUCUN' si rôle non listé. */
export function niveauDefautRole(role: string, vue: string): NiveauPermission {
  const defauts = DEFAUTS_PAR_ROLE[role];
  return defauts?.[vue] ?? 'AUCUN';
}

export const DEFAUTS_PAR_ROLE: Record<string, Record<string, NiveauPermission>> = {
  // ─── Administrateur système : administration complète de la plateforme ──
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
    messagerie: TOUS,
  },
  // ─── Direction Générale (matrice 14/12/2026 — colonne « Direction G. ») ──
  // Pilotage transversal : dossiers/import/technique/comptabilite et gestion
  // en MODIFICATION, reporting/direction/ia/chat en CONSULTATION, guides
  // (« aide ») éditables. permissions + portail réservés à l'ADMINISTRATEUR.
  // Le pare-feu Edge (readOnly retiré sur les modules M) et les gardes
  // applicatives des routes restent la seconde barrière.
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
    utilisateurs: M,
    permissions: N,
    configuration: M,
    // journal + kpi-collaborateurs en CONSULTATION (audit permissions
    // 18/12/2026, incohérences I-2/I-3 — honnêteté de l'affichage) : les
    // seules écritures de ces deux modules (purge du Journal de Bord,
    // objectifs/seuils KPI) exigent le niveau ADMINISTRATION et restent
    // refusées au Edge pour la DG — le MODIFICATION affiché promettait un
    // droit que le pare-feu ne peut pas appliquer.
    journal: C,
    'kpi-collaborateurs': C,
    ia: C,
    chat: C,
    portail: N,
    messagerie: C,
    aide: M,
  },
  // ─── Responsable de service (matrice 14/12/2026 — colonne « Resp. serv. »)
  // PÉRIMÈTRE IDENTIQUE à la Direction Générale. Les gardes applicatives de
  // service continuent de borner les ACTIONS côté routes : scopage KPI à son
  // service (R2 — fail-closed sans serviceResponsable), dispatching
  // technique borné au service TECHNIQUE, réponse DIC gardée par la route.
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
    permissions: N,
    configuration: M,
    // journal + kpi-collaborateurs : CONSULTATION — même raisonnement que la
    // DG (écritures du module réservées à l'ADMINISTRATION, incohérences I-2/I-3).
    journal: C,
    'kpi-collaborateurs': C,
    ia: C,
    chat: C,
    portail: N,
    messagerie: C,
    aide: M,
  },
  // ─── Accueil (matrice 14/12/2026 — colonne « Accueil ») ──────────────────
  // Réception : import + dossiers + sociétés + santé en MODIFICATION,
  // technique/assurés/prestataires en CONSULTATION, tableau de bord
  // (« direction ») en CONSULTATION scopée (branche dédiée /api/kpis).
  // Finance (comptabilite/reporting) et configuration fermées.
  ACCUEIL: {
    direction: C,
    dossiers: M,
    import: M,
    technique: C,
    comptabilite: N,
    reporting: N,
    assures: C,
    prestataires: C,
    societes: M,
    sante: M,
    utilisateurs: N,
    permissions: N,
    configuration: N,
    journal: N,
    'kpi-collaborateurs': C,
    ia: C,
    chat: C,
    portail: N,
    messagerie: N,
    aide: C,
  },
  // ─── Service Technique (matrice 14/12/2026 — colonne « Tech. ») ──────────
  // Analyse : technique + dossiers + assurés + prestataires + sociétés +
  // santé en MODIFICATION, import/comptabilite en CONSULTATION (lecture du
  // circuit), finance fermée. Tableau de bord en CONSULTATION scopée.
  TECHNIQUE: {
    direction: C,
    dossiers: M,
    import: C,
    technique: M,
    comptabilite: C,
    reporting: N,
    assures: M,
    prestataires: M,
    societes: M,
    sante: M,
    utilisateurs: N,
    permissions: N,
    configuration: N,
    journal: N,
    'kpi-collaborateurs': C,
    ia: C,
    chat: C,
    portail: N,
    messagerie: N,
    aide: C,
  },
  // ─── Comptabilité (matrice 14/12/2026 — colonne « Compta. ») ─────────────
  // Finance : comptabilite + reporting en MODIFICATION, dossiers + sociétés
  // en MODIFICATION, circuit (technique/import) en CONSULTATION, santé en
  // CONSULTATION (lecture actes). Configuration fermée.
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
    utilisateurs: N,
    permissions: N,
    configuration: N,
    journal: N,
    'kpi-collaborateurs': C,
    ia: C,
    chat: C,
    portail: N,
    messagerie: N,
    aide: C,
  },
  // ─── Contrôle Santé (matrice 14/12/2026 — colonne « Contrôle Santé ») ────
  // Analyse médicale : sante + dossiers en MODIFICATION, circuit en
  // CONSULTATION, tableau de bord (« direction ») en CONSULTATION scopée
  // SANS montants (branches /api/kpis dédiées — pare-feu financier maintenu :
  // comptabilite + reporting fermés, jamais de montant au Contrôle Santé).
  SANTE: {
    direction: C,
    dossiers: M,
    import: C,
    technique: C,
    comptabilite: N,
    reporting: N,
    assures: C,
    prestataires: C,
    societes: C,
    sante: M,
    utilisateurs: N,
    permissions: N,
    configuration: N,
    journal: N,
    'kpi-collaborateurs': C,
    ia: C,
    chat: C,
    portail: N,
    messagerie: N,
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
  '/api/portail-client',
  '/api/portail-prestataire',
  '/api/kpi/ma-performance',
  '/api/mail/send',
  '/api/mail/process',
  '/api/messagerie/workers',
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
  // Prévisualisation barème/plafond du formulaire de dossier (audit 2026-12) :
  // étape de CRÉATION de dossier → module « dossiers » (ACCUEIL et COMPTABILITE
  // sont en MODIFICATION sur ce module) — PAS le module « technique »
  // (consulter les outils technique ≠ calculer un dossier).
  { prefixe: '/api/technique/baremes', vue: 'dossiers' },
  { prefixe: '/api/technique', vue: 'technique' },
  { prefixe: '/api/baremes', vue: 'technique' },
  { prefixe: '/api/comptabilite', vue: 'comptabilite' },
  { prefixe: '/api/appels-fonds', vue: 'comptabilite' },
  // Rapports mensuels PDF + envoi par courriel (audit permissions 18/12/2026,
  // incohérence I-1) : SANS ce mapping, la route était hors matrice — le
  // pare-feu Edge admet COMPTABILITE (readOnly DG/RS) mais les surcharges
  // individuelles et le niveau du module « reporting » n'étaient JAMAIS
  // évalués : un compte restreint (reporting = AUCUN ou CONSULTATION)
  // conservait l'accès complet aux rapports financiers en appelant l'API
  // directement (contournement §5 du cahier : exports et rapports).
  { prefixe: '/api/reporting', vue: 'reporting' },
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
  { prefixe: '/api/portail', vue: 'portail' },
  { prefixe: '/api/utilisateurs', vue: 'utilisateurs' },
  { prefixe: '/api/historique-parametres', vue: 'journal' },
  { prefixe: '/api/bot-messages', vue: 'configuration' },
  { prefixe: '/api/bot-status', vue: 'configuration' },
  { prefixe: '/api/email-config', vue: 'configuration' },
  { prefixe: '/api/mail/dns-check', vue: 'configuration' },
  { prefixe: '/api/mail', vue: 'configuration' },
  // ─── Service de messagerie (30/12/2026) — module « messagerie » ──────────
  // Les workers (/api/messagerie/workers/*) sont HORS matrice (accès machine
  // Bearer CRON_SECRET fail-closed) ; les routes d'administration et de
  // supervision portent le module « messagerie » (DG = consultation).
  { prefixe: '/api/messagerie', vue: 'messagerie' },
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
 *
 * Matrice 14/12/2026 : le module « configuration » est porté à MODIFICATION
 * pour la Direction Générale et le Responsable de service — les routes de
 * configuration bots passent donc au régime STANDARD (GET → CONSULTATION,
 * écritures → MODIFICATION) et quittent cette table ; le plafond Edge
 * (PLAFONDS_PAR_ROLE) continue de fermer le module aux rôles de service.
 * Le paramétrage KPI (objectifs, seuils) et la purge du Journal de Bord
 * restent des actes d'ADMINISTRATION.
 */
const ROUTES_ADMINISTRATION: Record<string, { lecture: NiveauPermission; ecriture: NiveauPermission }> = {
  '/api/kpi/objectifs': { lecture: C, ecriture: 'ADMINISTRATION' },
  '/api/kpi/seuils': { lecture: C, ecriture: 'ADMINISTRATION' },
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
 * Exceptions conversationnelles / recherche : POST ≡ lecture (envoi d'une
 * question à l'assistant, recherche de dossiers dans le portail) — le niveau
 * CONSULTATION suffit (DG incluse), AUCUN suffit à bloquer.
 */
const EXCEPTIONS_LECTURE: Array<{ prefixe: string }> = [
  { prefixe: '/api/assistant' },
  { prefixe: '/api/portail' },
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

/**
 * Niveau EFFECTIF d'un compte sur un module (audit 16/12/2026 — règle du
 * cahier §5 : « permission effective = permission autorisée par le rôle ET
 * permission individuelle applicable »). Une surcharge ne peut JAMAIS porter
 * le compte au-delà du plafond Edge de son rôle :
 *   - au-delà, la surcharge est INOPÉRANTE (rognée au plafond) : les menus,
 *     l'éditeur et le pare-feu présentent toujours le même niveau — les
 *     droits affichés correspondent aux droits réellement appliqués ;
 *   - en dessous, la surcharge restreint (AUCUN masque, CONSULTATION passe
 *     le compte en lecture seule sur le module).
 * Ce plafonnement s'applique donc aussi APRÈS un changement de rôle : les
 * surcharges valides du RÔLE précédent ne dépassent plus le nouveau périmètre
 * (le changement de rôle incrémente sessionVersion → nouveaux jetons).
 */
export function niveauEffectif(
  role: string,
  vue: string,
  surcharge: NiveauPermission | undefined,
): NiveauPermission {
  const herite = niveauDefautRole(role, vue);
  const brut = surcharge ?? herite;
  const plafond = plafondRole(role, vue);
  return ORDRE_NIVEAU[brut] > ORDRE_NIVEAU[plafond] ? plafond : brut;
}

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
  const effectif = niveauEffectif(role, vue, surcharge);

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

/** Niveaux EFFECTIFS d'un utilisateur (défauts de rôle + surcharges, plafonnés). */
export async function niveauxEffectifs(role: string, utilisateurId: string): Promise<Record<string, NiveauPermission>> {
  const surcharges = await niveauxSurcharge(utilisateurId);
  return niveauxEffectifsDepuis(role, surcharges);
}

/**
 * Surcharges BRUTES d'un utilisateur (dict vue → niveau — lignes de la table
 * PermissionUtilisateur, même cache TTL / invalidation que niveauxEffectifs).
 * Permet à l'interface de distinguer l'HÉRITAGE du rôle d'une décision
 * EXPLICITE de l'administrateur : une surcharge enregistrée étend la
 * visibilité d'INTERFACE au-delà de la baseline de rôle (ex. « Gestion
 * Utilisateurs : Consultation » posée à un Responsable de service, dont le
 * menu reste masqué par la Règle n° 1 tant qu'aucune surcharge n'existe).
 */
export function surchargesUtilisateur(utilisateurId: string): Promise<Record<string, NiveauPermission>> {
  return niveauxSurcharge(utilisateurId);
}

/**
 * Résolution PURE des niveaux effectifs depuis un jeu de surcharges donné
 * (registre CANONIQUE des modules — un rôle interne inconnu ou incomplet
 * reçoit AUCUN partout : fail-closed, au lieu d'hériter silencieusement de
 * surcharges non plafonnées). Utilisée par la décision d'accès ET par la
 * lecture avant/après de la sauvegarde (une seule lecture base de chaque côté).
 */
export function niveauxEffectifsDepuis(
  role: string,
  surcharges: Record<string, NiveauPermission>,
): Record<string, NiveauPermission> {
  const effectifs: Record<string, NiveauPermission> = {};
  for (const m of MODULES_PERMISSIONNABLES) {
    effectifs[m.key] = niveauEffectif(role, m.key, surcharges[m.key]);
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
 * État journalisé d'un module : niveau effectif ET origine (héritage du rôle
 * ou surcharge individuelle). La diff du Journal de Bord (diffFields compare
 * les chaînes) détecte ainsi une modification même quand le NIVEAU ne change
 * pas — surcharge posée à l'égal de l'héritage, réinitialisation d'une
 * surcharge équivalente — qui serait sinon une écriture en base sans trace.
 */
function etatAvecOrigine(
  effectifs: Record<string, NiveauPermission>,
  surcharges: Record<string, NiveauPermission>,
): Record<string, string> {
  const etat: Record<string, string> = {};
  for (const [vue, niveau] of Object.entries(effectifs)) {
    etat[vue] = surcharges[vue] !== undefined
      ? `${niveau} — surcharge individuelle`
      : `${niveau} — héritage du rôle`;
  }
  return etat;
}

/**
 * Pose / retire les surcharges d'un utilisateur. `null` = retour à l'héritage
 * du rôle (ligne supprimée).
 *
 * Garanties (cahier §7-§10) :
 *   - TRANSACTION unique : un échec à mi-course n'écrit RIEN (état partiel
 *     impossible) et la réponse n'est jamais un succès trompeur ;
 *   - refus fail-closed d'un compte externe (portails : hors matrice) ;
 *   - journalisation par module avec l'ORIGINE (héritage / surcharge /
 *     réinitialisation), sous un même operationId ;
 *   - invalidation du cache de décision APRÈS le commit (révocation immédiate,
 *     jamais l'inverse : une requête parallèle ne relit pas un état périmé).
 */
export async function sauvegarderPermissions(
  utilisateurId: string,
  roleCible: string,
  permissions: Record<string, NiveauPermission | null>,
  accordePar: { id: string; nom: string; role: string },
  request?: Request,
  cibleNom?: string,
): Promise<ResultatSauvegarde> {
  const { logAuditOperation } = await import('./audit-log');

  // Défense en profondeur : les portails externes (isolation serveur) ne sont
  // jamais modifiés via la matrice, même si la garde de la route était contournée.
  if (!roleSoumisMatrice(roleCible)) {
    return { ok: false, erreur: 'Les comptes de portail (externes) sont hors matrice.' };
  }

  const surchargesAvantLignes = await db.permissionUtilisateur.findMany({
    where: { utilisateurId },
    select: { vue: true, niveau: true },
  });
  const surchargesAvant: Record<string, NiveauPermission> = {};
  for (const l of surchargesAvantLignes) surchargesAvant[l.vue] = l.niveau as NiveauPermission;
  const avantEffectifs = niveauxEffectifsDepuis(roleCible, surchargesAvant);

  // ─── Écritures ATOMIQUES (§7-7 : jamais de succès partiel) ──────────────────
  await db.$transaction(async (tx) => {
    for (const [vue, niveau] of Object.entries(permissions)) {
      if (niveau === null) {
        await tx.permissionUtilisateur.deleteMany({ where: { utilisateurId, vue } });
      } else {
        await tx.permissionUtilisateur.upsert({
          where: { utilisateurId_vue: { utilisateurId, vue } },
          create: { utilisateurId, vue, niveau, accordeParId: accordePar.id },
          update: { niveau, accordeParId: accordePar.id },
        });
      }
    }
  });

  // Le cache ne peut être invalidé qu'APRÈS le commit : une requête parallèle
  // relit alors l'état frais depuis la base (révocation immédiate, §7-8).
  invaliderCachePermissions(utilisateurId);
  const surchargesApresLignes = await db.permissionUtilisateur.findMany({
    where: { utilisateurId },
    select: { vue: true, niveau: true },
  });
  const surchargesApres: Record<string, NiveauPermission> = {};
  for (const l of surchargesApresLignes) surchargesApres[l.vue] = l.niveau as NiveauPermission;
  const apresEffectifs = niveauxEffectifsDepuis(roleCible, surchargesApres);

  // ─── Traçabilité (§10) : une ligne PAR MODULE modifié, niveau + origine ─────
  await logAuditOperation({
    entite: 'Utilisateur',
    entiteId: utilisateurId,
    action: 'MODIFICATION',
    ancien: etatAvecOrigine(avantEffectifs, surchargesAvant),
    nouveau: etatAvecOrigine(apresEffectifs, surchargesApres),
    modifiePar: accordePar.nom,
    modifieParId: accordePar.id,
    roleUtilisateur: accordePar.role,
    module: 'Accès & Permissions',
    objet: cibleNom ? `Matrice des accès — ${cibleNom}` : 'Matrice des accès',
    motif: 'Surcharges individuelles : pose (surcharge), retour à l\u2019héritage (réinitialisation)',
    request,
  });

  return { ok: true, effectifs: apresEffectifs };
}
