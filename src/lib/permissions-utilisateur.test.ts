/**
 * Tests de la matrice d'accès par utilisateur (deux niveaux d'administration).
 * ────────────────────────────────────────────────────────────────────────────
 * SOURCE : « Matrice des accès par défaut — InnovA » du 14/12/2026.
 * 1. INVARIANT FONDAMENTAL : pour toute route Edge-passable d'un rôle interne,
 *    le niveau PAR DÉFAUT du rôle doit suffire (sinon un compte existant
 *    perdrait l'accès à une API qui lui est ouverte aujourd'hui). Exception
 *    documentée : /api/aide — la baseline Edge est élargie pour permettre
 *    l'extension par surcharge (les rôles de service héritent de la
 *    CONSULTATION et l'admin peut les porter en MODIFICATION).
 * 2. ALIGNEMENT PLAFONDS : le défaut hérité du rôle EST le plafond Edge du
 *    rôle (matrice alignée) — la surcharge ne sert qu'à restreindre.
 * 3. Défauts par rôle = table de la matrice du 14/12/2026 (DG identique au
 *    Responsable de service ; permissions + portail réservés à l'ADMIN ;
 *    ia / chat / direction en CONSULTATION ; kpi-collaborateurs en
 *    MODIFICATION pour tous ; pare-feu financier SANTE intact).
 * 4. Exclusions de matrice : portails externes, espaces personnels, infra.
 */

import { describe, it, expect, vi } from 'vitest';

// Le module porte la logique ET l'accès Prisma : la couche DB est simulée
// (les fonctions testées ici sont pures).
vi.mock('@/lib/db', () => ({ db: {} }));

import { API_PERMISSIONS, matchPermission } from './api-permissions';
import {
  DEFAUTS_PAR_ROLE,
  niveauDefautRole,
  niveauRequis,
  vueDeRoute,
  roleSoumisMatrice,
} from './permissions-utilisateur';
import {
  ORDRE_NIVEAU,
  MODULES_PERMISSIONNABLES,
  PLAFONDS_PAR_ROLE,
  plafondRole,
  NIVEAUX_PERMISSION,
  type NiveauPermission,
} from './modules-permissionnables';

const INTERNES = ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE', 'ACCUEIL', 'TECHNIQUE', 'COMPTABILITE', 'SANTE'];
const EXTERNES = ['PORTAIL_CLIENT', 'CONTACT_ENTREPRISE', 'PRESTATAIRE'];

/** Baseline Edge élargie VOLONTAIREMENT pour l'extension par surcharge :
 *  /api/aide (créer/modifier les guides — ADMIN + DG par défaut, rôles de
 *  service sur surcharge). La matrice côté Node applique le niveau requis
 *  sur cette route. */
const EXTENSIONS_PAR_SURCHARGE = new Set<string>(['/api/aide']);

/** Le rôle passe-t-il le pare-feu Edge pour ce préfixe × méthode ? */
function edgePassable(
  prefixe: string,
  perm: (typeof API_PERMISSIONS)[string],
  role: string,
  method: string,
): boolean {
  if (perm.only && !perm.only.includes(method)) return false;
  if (perm.readOnly?.includes(role as never)) return method === 'GET' || method === 'HEAD';
  const listeMethode = perm.methods?.[method];
  if (listeMethode) return listeMethode.includes(role as never);
  return perm.roles.includes(role as never);
}

// ─── Modules & niveaux ───────────────────────────────────────────────────────

describe('modules permissionnables', () => {
  it('les 20 modules ont des clés uniques', () => {
    const cles = MODULES_PERMISSIONNABLES.map(m => m.key);
    expect(new Set(cles).size).toBe(cles.length);
    expect(cles.length).toBe(20);
  });

  it('les 4 niveaux sont strictement ordonnés', () => {
    expect(ORDRE_NIVEAU.AUCUN).toBeLessThan(ORDRE_NIVEAU.CONSULTATION);
    expect(ORDRE_NIVEAU.CONSULTATION).toBeLessThan(ORDRE_NIVEAU.MODIFICATION);
    expect(ORDRE_NIVEAU.MODIFICATION).toBeLessThan(ORDRE_NIVEAU.ADMINISTRATION);
  });

  it('plafond fail-closed pour un rôle inconnu', () => {
    expect(plafondRole('ROLE_INCONNU', 'dossiers')).toBe('AUCUN');
  });

  it('l\u2019Administrateur système reste ADMINISTRATION partout', () => {
    for (const m of MODULES_PERMISSIONNABLES) {
      expect(plafondRole('ADMINISTRATEUR', m.key)).toBe('ADMINISTRATION');
      expect(niveauDefautRole('ADMINISTRATEUR', m.key)).toBe('ADMINISTRATION');
    }
  });
});

// ─── Exclusions de matrice ───────────────────────────────────────────────────

describe('vueDeRoute — hors matrice', () => {
  it('les portails externes, espaces personnels et infra ne sont PAS évalués', () => {
    for (const route of [
      '/api/portail-client', '/api/portail-client/export',
      '/api/portail-prestataire', '/api/portail-prestataire/actes',
      '/api/profil', '/api/profil/changer-mot-de-passe',
      '/api/kpi/ma-performance', '/api/mail/send', '/api/mail/process',
      '/api/sante/verifier-assure', '/api/auth/session', '/api/cron/rapport-mensuel',
      '/api/health', '/api/setup', '/api/session/lockout',
      '/api/permissions', '/api/permissions/mes-permissions',
    ]) {
      expect(vueDeRoute(route)).toBeNull();
    }
  });

  it('les rôles externes contournent la matrice (isolation serveur inchangée)', () => {
    for (const role of EXTERNES) {
      expect(roleSoumisMatrice(role)).toBe(false);
    }
    for (const role of INTERNES) {
      expect(roleSoumisMatrice(role)).toBe(true);
    }
  });
});

describe('vueDeRoute — mapping route → module', () => {
  const cas: Array<[string, string]> = [
    ['/api/dossiers', 'dossiers'], ['/api/dic', 'dossiers'], ['/api/upload', 'dossiers'],
    ['/api/alertes', 'dossiers'], ['/api/import', 'import'], ['/api/email-mensuel', 'import'],
    ['/api/kpis', 'direction'], ['/api/technique/societes', 'technique'],
    ['/api/baremes', 'technique'], ['/api/comptabilite/rapprochement', 'comptabilite'],
    ['/api/appels-fonds', 'comptabilite'], ['/api/contrats', 'societes'],
    ['/api/assures', 'assures'], ['/api/prestataires/groupes', 'prestataires'],
    ['/api/societes', 'societes'], ['/api/entreprises', 'societes'],
    ['/api/entreprise-contacts', 'societes'], ['/api/sante/actes-assure', 'sante'],
    ['/api/controle-medical', 'sante'], ['/api/kpi/objectifs', 'kpi-collaborateurs'],
    ['/api/kpi/performance', 'kpi-collaborateurs'], ['/api/ia', 'ia'],
    ['/api/assistant', 'chat'], ['/api/aide', 'aide'], ['/api/portail', 'portail'],
    ['/api/utilisateurs', 'utilisateurs'], ['/api/historique-parametres', 'journal'],
    ['/api/bot-status', 'configuration'], ['/api/email-config', 'configuration'],
  ];
  it.each(cas)('%s → %s', (route, vue) => {
    expect(vueDeRoute(route)).toBe(vue);
  });

  it('le préfixe le plus long gagne (dic ≠ dossiers, portail ≠ portail-client)', () => {
    expect(vueDeRoute('/api/dic/reponse')).toBe('dossiers');
    expect(vueDeRoute('/api/portail-client/export')).toBeNull();
  });
});

describe('niveauRequis — consultation ≠ modification ≠ administration', () => {
  it('GET → CONSULTATION, écritures → MODIFICATION', () => {
    expect(niveauRequis('/api/dossiers', 'GET')).toBe('CONSULTATION');
    expect(niveauRequis('/api/dossiers', 'POST')).toBe('MODIFICATION');
    expect(niveauRequis('/api/dossiers', 'DELETE')).toBe('MODIFICATION');
  });

  it('le paramétrage métier exige ADMINISTRATION', () => {
    expect(niveauRequis('/api/kpi/objectifs', 'POST')).toBe('ADMINISTRATION');
    expect(niveauRequis('/api/kpi/seuils', 'PUT')).toBe('ADMINISTRATION');
    expect(niveauRequis('/api/historique-parametres', 'GET')).toBe('CONSULTATION');
    expect(niveauRequis('/api/historique-parametres', 'DELETE')).toBe('ADMINISTRATION');
  });

  it('matrice 14/12/2026 : la configuration bots passe au régime standard (M pour DG/RS)', () => {
    expect(niveauRequis('/api/bot-status', 'GET')).toBe('CONSULTATION');
    expect(niveauRequis('/api/bot-messages', 'POST')).toBe('MODIFICATION');
    expect(niveauRequis('/api/email-config', 'PUT')).toBe('MODIFICATION');
    expect(niveauRequis('/api/mail/dns-check', 'GET')).toBe('CONSULTATION');
  });

  it('l\u2019Assistant IA : discuter est un acte de CONSULTATION (même POST)', () => {
    expect(niveauRequis('/api/assistant', 'POST')).toBe('CONSULTATION');
    expect(niveauRequis('/api/assistant', 'GET')).toBe('CONSULTATION');
  });
});

// ─── INVARIANT : défauts ≥ baseline Edge ─────────────────────────────────────

describe('INVARIANT — aucun compte existant ne perd l\u2019accès à une API ouverte', () => {
  const METHODES = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

  it('pour chaque préfixe × rôle × méthode Edge-passable, le défaut suffit', () => {
    const violations: string[] = [];
    for (const [prefixe, perm] of Object.entries(API_PERMISSIONS)) {
      const vue = vueDeRoute(prefixe);
      if (!vue) continue; // hors matrice — garde Edge seule
      for (const role of INTERNES) {
        for (const method of METHODES) {
          if (!edgePassable(prefixe, perm, role, method)) continue;
          if (EXTENSIONS_PAR_SURCHARGE.has(prefixe)) continue;
          const defaut = niveauDefautRole(role, vue);
          const requis = niveauRequis(prefixe, method) as NiveauPermission;
          if (ORDRE_NIVEAU[defaut] < ORDRE_NIVEAU[requis]) {
            violations.push(`${role} ${method} ${prefixe} (module ${vue}) : défaut ${defaut} < requis ${requis}`);
          }
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it('l\u2019extension par surcharge documentée est /api/aide', () => {
    expect([...EXTENSIONS_PAR_SURCHARGE].sort()).toEqual(['/api/aide']);
    // Aide : DG en MODIFICATION par défaut (§2 — guides éditables), rôles de
    // service en CONSULTATION (refus par défaut, extension par surcharge).
    expect(matchPermission('/api/aide', 'POST', 'DIRECTION_GENERALE').allowed).toBe(true);
    expect(matchPermission('/api/aide', 'POST', 'ACCUEIL').allowed).toBe(true); // baseline Edge
    expect(niveauRequis('/api/aide', 'POST')).toBe('MODIFICATION');
    expect(niveauDefautRole('DIRECTION_GENERALE', 'aide')).toBe('MODIFICATION');
    expect(niveauDefautRole('ACCUEIL', 'aide')).toBe('CONSULTATION');
    expect(plafondRole('ACCUEIL', 'aide')).toBe('MODIFICATION');
    // /api/utilisateurs n'est PLUS une extension : DG et RS héritent de la
    // MODIFICATION par défaut (matrice 14/12/2026).
    expect(matchPermission('/api/utilisateurs', 'POST', 'DIRECTION_GENERALE').allowed).toBe(true);
    expect(matchPermission('/api/utilisateurs', 'POST', 'RESPONSABLE_SERVICE').allowed).toBe(true);
    expect(niveauDefautRole('DIRECTION_GENERALE', 'utilisateurs')).toBe('MODIFICATION');
    expect(niveauDefautRole('RESPONSABLE_SERVICE', 'utilisateurs')).toBe('MODIFICATION');
  });
});

// ─── Baseline Edge par rôle (matrice 14/12/2026) ─────────────────────────────

describe('Edge DIRECTION_GENERALE — modules M ouverts, modules C/CAUCUN fermés', () => {
  const ecritureDG: Array<[string, string]> = [
    ['/api/dossiers', 'POST'], ['/api/dossiers', 'PATCH'], ['/api/dossiers', 'PUT'],
    ['/api/import', 'POST'], ['/api/comptabilite/import-suivi', 'POST'],
    ['/api/comptabilite/rapprochement', 'POST'], ['/api/appels-fonds', 'POST'],
    ['/api/technique/import-isa', 'POST'], ['/api/baremes', 'POST'],
    ['/api/technique/societes', 'POST'], ['/api/assures', 'POST'],
    ['/api/assures/import', 'POST'], ['/api/prestataires', 'POST'],
    ['/api/prestataires/groupes', 'POST'], ['/api/societes', 'POST'],
    ['/api/contrats', 'POST'], ['/api/sante/simuler-acte', 'POST'],
    ['/api/controle-medical', 'POST'], ['/api/utilisateurs', 'POST'],
    ['/api/bot-messages', 'POST'], ['/api/email-config', 'PUT'],
    ['/api/upload', 'POST'], ['/api/email-mensuel', 'POST'],
  ];
  it.each(ecritureDG)('DG %s %s → autorisé (module en MODIFICATION)', (route, method) => {
    expect(matchPermission(route, method, 'DIRECTION_GENERALE').allowed).toBe(true);
  });

  const refusDG: Array<[string, string]> = [
    ['/api/dossiers', 'DELETE'], // suppression = acte d'ADMINISTRATION
    ['/api/reporting', 'POST'], // module reporting = CONSULTATION
    ['/api/reporting', 'DELETE'],
    ['/api/portail', 'GET'], // module réservé à l'ADMINISTRATEUR
    ['/api/portail', 'POST'],
    ['/api/kpi/objectifs', 'POST'], // paramétrage KPI = ADMINISTRATION
    ['/api/kpi/seuils', 'PUT'],
    ['/api/appels-fonds', 'DELETE'],
    ['/api/contrats', 'DELETE'],
    ['/api/baremes', 'DELETE'],
    ['/api/societes', 'DELETE'],
    ['/api/historique-parametres', 'DELETE'], // purge du journal = ADMINISTRATION
  ];
  it.each(refusDG)('DG %s %s → refusé au Edge', (route, method) => {
    expect(matchPermission(route, method, 'DIRECTION_GENERALE').allowed).toBe(false);
  });

  it('DG consulte les modules en CONSULTATION (GET)', () => {
    expect(matchPermission('/api/reporting', 'GET', 'DIRECTION_GENERALE').allowed).toBe(true);
    expect(matchPermission('/api/kpis', 'GET', 'DIRECTION_GENERALE').allowed).toBe(true);
    expect(matchPermission('/api/ia', 'GET', 'DIRECTION_GENERALE').allowed).toBe(true);
    expect(matchPermission('/api/assistant', 'POST', 'DIRECTION_GENERALE').allowed).toBe(true);
    expect(matchPermission('/api/bot-status', 'GET', 'DIRECTION_GENERALE').allowed).toBe(true);
    expect(matchPermission('/api/historique-parametres', 'GET', 'DIRECTION_GENERALE').allowed).toBe(true);
  });

  it('DG discute avec l\u2019Assistant IA (GET et POST)', () => {
    expect(matchPermission('/api/assistant', 'GET', 'DIRECTION_GENERALE').allowed).toBe(true);
    expect(matchPermission('/api/assistant', 'POST', 'DIRECTION_GENERALE').allowed).toBe(true);
  });

  it('le pare-feu financier SANTE est INTACT (scopage sans montant sur /api/kpis)', () => {
    // Module « direction » = CONSULTATION pour SANTE — mais via une branche
    // dédiée SANS montant (kpis/route.ts) ; le pare-feu des routes
    // financières reste intégral.
    expect(matchPermission('/api/reporting', 'GET', 'SANTE').allowed).toBe(false);
    expect(matchPermission('/api/comptabilite/rapprochement', 'GET', 'SANTE').allowed).toBe(false);
    expect(matchPermission('/api/comptabilite/import-suivi', 'GET', 'SANTE').allowed).toBe(false);
    expect(matchPermission('/api/appels-fonds', 'GET', 'SANTE').allowed).toBe(false);
    // Le tableau de bord scopé (réception/productivité sans montants) est ouvert :
    expect(matchPermission('/api/kpis', 'GET', 'SANTE').allowed).toBe(true);
    expect(matchPermission('/api/kpis', 'GET', 'ACCUEIL').allowed).toBe(true);
  });

  it('les autres rôles conservent leur baseline (ajustée à la matrice)', () => {
    expect(matchPermission('/api/dossiers', 'POST', 'ACCUEIL').allowed).toBe(true);
    expect(matchPermission('/api/dossiers', 'GET', 'SANTE').allowed).toBe(true);
    expect(matchPermission('/api/dossiers', 'POST', 'SANTE').allowed).toBe(false);
    expect(matchPermission('/api/utilisateurs', 'GET', 'TECHNIQUE').allowed).toBe(false);
    expect(matchPermission('/api/portail-client', 'GET', 'PORTAIL_CLIENT').allowed).toBe(true);
    // Module « portail » fermé aux rôles de service (matrice 14/12/2026) :
    expect(matchPermission('/api/portail', 'GET', 'ACCUEIL').allowed).toBe(false);
    expect(matchPermission('/api/portail', 'GET', 'TECHNIQUE').allowed).toBe(false);
    expect(matchPermission('/api/portail', 'GET', 'COMPTABILITE').allowed).toBe(false);
    // Module « import » = CONSULTATION pour Technique / Comptabilité / Santé :
    expect(matchPermission('/api/import', 'GET', 'TECHNIQUE').allowed).toBe(true);
    expect(matchPermission('/api/import', 'POST', 'TECHNIQUE').allowed).toBe(false);
    expect(matchPermission('/api/import', 'GET', 'COMPTABILITE').allowed).toBe(true);
    expect(matchPermission('/api/import', 'GET', 'SANTE').allowed).toBe(true);
    // Module « chat » = CONSULTATION pour le Responsable de service :
    expect(matchPermission('/api/assistant', 'POST', 'RESPONSABLE_SERVICE').allowed).toBe(true);
    expect(matchPermission('/api/ia', 'GET', 'RESPONSABLE_SERVICE').allowed).toBe(true);
    // Audit permissions 18/12/2026 (I-4) : SANTE charge les alertes IA du
    // détail de dossier — le Edge ne doit plus le refuser :
    expect(matchPermission('/api/alertes', 'GET', 'SANTE').allowed).toBe(true);
    // kpi-collaborateurs = CONSULTATION pour les rôles internes non-admins
    // (I-3 : le paramétrage objectifs/seuils exige ADMINISTRATION) :
    expect(matchPermission('/api/kpi/performance', 'GET', 'ACCUEIL').allowed).toBe(true);
    expect(matchPermission('/api/kpi/performance', 'GET', 'TECHNIQUE').allowed).toBe(true);
    expect(matchPermission('/api/kpi/performance', 'GET', 'COMPTABILITE').allowed).toBe(true);
    expect(matchPermission('/api/kpi/performance', 'GET', 'SANTE').allowed).toBe(true);
    // Paramétrage KPI toujours réservé à l'ADMINISTRATEUR :
    expect(matchPermission('/api/kpi/objectifs', 'POST', 'ACCUEIL').allowed).toBe(false);
    expect(matchPermission('/api/kpi/objectifs', 'POST', 'DIRECTION_GENERALE').allowed).toBe(false);
    // Audit permissions 18/12/2026 (I-1) : /api/reporting est sous matrice
    // individuelle — le Edge admet COMPTABILITE (écritures) et DG/RS (readOnly) :
    expect(matchPermission('/api/reporting/rapport', 'GET', 'COMPTABILITE').allowed).toBe(true);
    expect(matchPermission('/api/reporting/rapport', 'GET', 'ACCUEIL').allowed).toBe(false);
  });
});

// ─── Défauts par rôle — matrice du 14/12/2026 ────────────────────────────────

describe('matrice complète — 7 rôles × 20 modules', () => {
  it('chaque rôle interne porte un registre COMPLET des 20 modules', () => {
    for (const role of INTERNES) {
      expect(Object.keys(DEFAUTS_PAR_ROLE[role] ?? {}).sort())
        .toEqual(MODULES_PERMISSIONNABLES.map(m => m.key).sort());
    }
  });

  it('le défaut hérité ne dépasse JAMAIS le plafond Edge du rôle (matrice alignée)', () => {
    const exceptions: string[] = [];
    for (const role of INTERNES) {
      for (const m of MODULES_PERMISSIONNABLES) {
        const defaut = niveauDefautRole(role, m.key);
        const plafond = plafondRole(role, m.key);
        expect(ORDRE_NIVEAU[defaut]).toBeLessThanOrEqual(ORDRE_NIVEAU[plafond]);
        if (defaut !== plafond) exceptions.push(`${role}/${m.key}`);
      }
    }
    // SEULE extension par surcharge documentée : les guides (« aide »)
    // restent éditables pour un rôle de service (modèle GuideAide).
    expect(exceptions.sort()).toEqual([
      'ACCUEIL/aide', 'COMPTABILITE/aide', 'SANTE/aide', 'TECHNIQUE/aide',
    ]);
  });

  it('PLAFONDS_PAR_ROLE liste exactement les 7 rôles internes', () => {
    expect(Object.keys(PLAFONDS_PAR_ROLE).sort()).toEqual([...INTERNES].sort());
  });

  it('Direction Générale et Responsable de service : PÉRIMÈTRE IDENTIQUE', () => {
    for (const m of MODULES_PERMISSIONNABLES) {
      expect(niveauDefautRole('RESPONSABLE_SERVICE', m.key))
        .toBe(niveauDefautRole('DIRECTION_GENERALE', m.key));
    }
  });

  it('DG : gestion des flux en MODIFICATION, vision en CONSULTATION', () => {
    for (const vue of ['dossiers', 'import', 'technique', 'comptabilite', 'assures', 'prestataires', 'societes', 'sante', 'utilisateurs', 'configuration', 'aide']) {
      expect(niveauDefautRole('DIRECTION_GENERALE', vue)).toBe('MODIFICATION');
    }
    // 18/12/2026 (I-2/I-3) : journal + kpi-collaborateurs en CONSULTATION —
    // leurs écritures (purge, objectifs/seuils) exigent ADMINISTRATION.
    for (const vue of ['direction', 'reporting', 'ia', 'chat', 'journal', 'kpi-collaborateurs']) {
      expect(niveauDefautRole('DIRECTION_GENERALE', vue)).toBe('CONSULTATION');
    }
    for (const vue of ['permissions', 'portail']) {
      expect(niveauDefautRole('DIRECTION_GENERALE', vue)).toBe('AUCUN');
    }
  });

  it('ACCUEIL : réception en MODIFICATION, circuit en CONSULTATION, finance fermée', () => {
    for (const vue of ['dossiers', 'import', 'societes', 'sante']) {
      expect(niveauDefautRole('ACCUEIL', vue)).toBe('MODIFICATION');
    }
    for (const vue of ['direction', 'technique', 'assures', 'prestataires', 'ia', 'chat', 'aide', 'kpi-collaborateurs']) {
      expect(niveauDefautRole('ACCUEIL', vue)).toBe('CONSULTATION');
    }
    for (const vue of ['comptabilite', 'reporting', 'utilisateurs', 'permissions', 'configuration', 'journal', 'portail']) {
      expect(niveauDefautRole('ACCUEIL', vue)).toBe('AUCUN');
    }
  });

  it('TECHNIQUE : analyse en MODIFICATION, import/comptabilite en CONSULTATION', () => {
    for (const vue of ['dossiers', 'technique', 'assures', 'prestataires', 'societes', 'sante']) {
      expect(niveauDefautRole('TECHNIQUE', vue)).toBe('MODIFICATION');
    }
    for (const vue of ['direction', 'import', 'comptabilite', 'ia', 'chat', 'aide', 'kpi-collaborateurs']) {
      expect(niveauDefautRole('TECHNIQUE', vue)).toBe('CONSULTATION');
    }
    for (const vue of ['reporting', 'utilisateurs', 'permissions', 'configuration', 'journal', 'portail']) {
      expect(niveauDefautRole('TECHNIQUE', vue)).toBe('AUCUN');
    }
  });

  it('COMPTABILITE : finance en MODIFICATION, circuit en CONSULTATION', () => {
    for (const vue of ['dossiers', 'comptabilite', 'reporting', 'societes']) {
      expect(niveauDefautRole('COMPTABILITE', vue)).toBe('MODIFICATION');
    }
    for (const vue of ['direction', 'import', 'technique', 'assures', 'prestataires', 'sante', 'ia', 'chat', 'aide', 'kpi-collaborateurs']) {
      expect(niveauDefautRole('COMPTABILITE', vue)).toBe('CONSULTATION');
    }
    for (const vue of ['utilisateurs', 'permissions', 'configuration', 'journal', 'portail']) {
      expect(niveauDefautRole('COMPTABILITE', vue)).toBe('AUCUN');
    }
  });

  it('SANTE : analyse médicale en MODIFICATION, JAMAIS la finance', () => {
    expect(niveauDefautRole('SANTE', 'sante')).toBe('MODIFICATION');
    expect(niveauDefautRole('SANTE', 'dossiers')).toBe('MODIFICATION');
    expect(niveauDefautRole('SANTE', 'kpi-collaborateurs')).toBe('CONSULTATION');
    for (const vue of ['direction', 'import', 'technique', 'assures', 'prestataires', 'societes', 'ia', 'chat', 'aide']) {
      expect(niveauDefautRole('SANTE', vue)).toBe('CONSULTATION');
    }
    // Pare-feu financier : comptabilite / reporting fermés pour SANTE.
    for (const vue of ['comptabilite', 'reporting', 'utilisateurs', 'permissions', 'configuration', 'journal', 'portail']) {
      expect(niveauDefautRole('SANTE', vue)).toBe('AUCUN');
    }
  });

  it('RESPONSABLE_SERVICE : périmètre de direction + gardes applicatives de service', () => {
    // Le scopage serveur (KPI à son service, dispatching TECHNIQUE,
    // réponse DIC gardée par la route) borne les ACTIONS — la matrice ne
    // définit que le niveau hérité.
    expect(niveauDefautRole('RESPONSABLE_SERVICE', 'kpi-collaborateurs')).toBe('CONSULTATION');
    expect(niveauDefautRole('RESPONSABLE_SERVICE', 'aide')).toBe('MODIFICATION');
    expect(niveauDefautRole('RESPONSABLE_SERVICE', 'dossiers')).toBe('MODIFICATION');
  });

  it('tout niveau par défaut appartient au référentiel des 4 niveaux', () => {
    for (const role of INTERNES) {
      for (const m of MODULES_PERMISSIONNABLES) {
        expect(NIVEAUX_PERMISSION).toContain(niveauDefautRole(role, m.key));
      }
    }
  });
});

// ─── Verrou littéral — matrice du 14/12/2026, cellule par cellule ────────────

/**
 * Table LITTÉRALE des 140 cellules de la « Matrice des accès par défaut —
 * InnovA » du 14/12/2026 : toute dérive silencieuse d'une cellule — même
 * cohérente en apparence — casse ce verrou (— → AUCUN · C → CONSULTATION ·
 * M → MODIFICATION · ADM → ADMINISTRATION).
 */
const MATRICE_14_12_2026: Record<string, Record<string, NiveauPermission>> = {
  ADMINISTRATEUR: {
    direction: 'ADMINISTRATION', dossiers: 'ADMINISTRATION', import: 'ADMINISTRATION',
    technique: 'ADMINISTRATION', comptabilite: 'ADMINISTRATION', reporting: 'ADMINISTRATION',
    assures: 'ADMINISTRATION', prestataires: 'ADMINISTRATION', societes: 'ADMINISTRATION',
    sante: 'ADMINISTRATION', utilisateurs: 'ADMINISTRATION', permissions: 'ADMINISTRATION',
    configuration: 'ADMINISTRATION', journal: 'ADMINISTRATION',
    'kpi-collaborateurs': 'ADMINISTRATION', ia: 'ADMINISTRATION', chat: 'ADMINISTRATION',
    // 30/12/2026 — service de messagerie (ADMINISTRATION partout pour l'ADMIN)
    messagerie: 'ADMINISTRATION', portail: 'ADMINISTRATION', aide: 'ADMINISTRATION',
  },
  DIRECTION_GENERALE: {
    direction: 'CONSULTATION', dossiers: 'MODIFICATION', import: 'MODIFICATION',
    technique: 'MODIFICATION', comptabilite: 'MODIFICATION', reporting: 'CONSULTATION',
    assures: 'MODIFICATION', prestataires: 'MODIFICATION', societes: 'MODIFICATION',
    sante: 'MODIFICATION', utilisateurs: 'MODIFICATION', permissions: 'AUCUN',
    configuration: 'MODIFICATION',
    // 18/12/2026 (audit permissions, I-2/I-3) : journal et kpi-collaborateurs
    // en CONSULTATION — leurs seules écritures exigent ADMINISTRATION.
    journal: 'CONSULTATION',
    'kpi-collaborateurs': 'CONSULTATION', ia: 'CONSULTATION', chat: 'CONSULTATION',
    // 30/12/2026 : messagerie en CONSULTATION (supervision seule — écritures
    // refusées au Edge, plafond aligné sur le réel).
    messagerie: 'CONSULTATION', portail: 'AUCUN', aide: 'MODIFICATION',
  },
  RESPONSABLE_SERVICE: {
    direction: 'CONSULTATION', dossiers: 'MODIFICATION', import: 'MODIFICATION',
    technique: 'MODIFICATION', comptabilite: 'MODIFICATION', reporting: 'CONSULTATION',
    assures: 'MODIFICATION', prestataires: 'MODIFICATION', societes: 'MODIFICATION',
    sante: 'MODIFICATION', utilisateurs: 'MODIFICATION', permissions: 'AUCUN',
    configuration: 'MODIFICATION', journal: 'CONSULTATION',
    'kpi-collaborateurs': 'CONSULTATION', ia: 'CONSULTATION', chat: 'CONSULTATION',
    // 30/12/2026 : messagerie en CONSULTATION (DG ≡ RS — le menu reste
    // masqué au RS, les écritures Edge sont refusées : supervision seule).
    messagerie: 'CONSULTATION', portail: 'AUCUN', aide: 'MODIFICATION',
  },
  ACCUEIL: {
    direction: 'CONSULTATION', dossiers: 'MODIFICATION', import: 'MODIFICATION',
    technique: 'CONSULTATION', comptabilite: 'AUCUN', reporting: 'AUCUN',
    assures: 'CONSULTATION', prestataires: 'CONSULTATION', societes: 'MODIFICATION',
    sante: 'MODIFICATION', utilisateurs: 'AUCUN', permissions: 'AUCUN',
    configuration: 'AUCUN', journal: 'AUCUN', 'kpi-collaborateurs': 'CONSULTATION',
    ia: 'CONSULTATION', chat: 'CONSULTATION',
    messagerie: 'AUCUN', portail: 'AUCUN', aide: 'CONSULTATION',
  },
  TECHNIQUE: {
    direction: 'CONSULTATION', dossiers: 'MODIFICATION', import: 'CONSULTATION',
    technique: 'MODIFICATION', comptabilite: 'CONSULTATION', reporting: 'AUCUN',
    assures: 'MODIFICATION', prestataires: 'MODIFICATION', societes: 'MODIFICATION',
    sante: 'MODIFICATION', utilisateurs: 'AUCUN', permissions: 'AUCUN',
    configuration: 'AUCUN', journal: 'AUCUN', 'kpi-collaborateurs': 'CONSULTATION',
    ia: 'CONSULTATION', chat: 'CONSULTATION',
    messagerie: 'AUCUN', portail: 'AUCUN', aide: 'CONSULTATION',
  },
  COMPTABILITE: {
    direction: 'CONSULTATION', dossiers: 'MODIFICATION', import: 'CONSULTATION',
    technique: 'CONSULTATION', comptabilite: 'MODIFICATION', reporting: 'MODIFICATION',
    assures: 'CONSULTATION', prestataires: 'CONSULTATION', societes: 'MODIFICATION',
    sante: 'CONSULTATION', utilisateurs: 'AUCUN', permissions: 'AUCUN',
    configuration: 'AUCUN', journal: 'AUCUN', 'kpi-collaborateurs': 'CONSULTATION',
    ia: 'CONSULTATION', chat: 'CONSULTATION',
    messagerie: 'AUCUN', portail: 'AUCUN', aide: 'CONSULTATION',
  },
  SANTE: {
    direction: 'CONSULTATION', dossiers: 'MODIFICATION', import: 'CONSULTATION',
    technique: 'CONSULTATION', comptabilite: 'AUCUN', reporting: 'AUCUN',
    assures: 'CONSULTATION', prestataires: 'CONSULTATION', societes: 'CONSULTATION',
    sante: 'MODIFICATION', utilisateurs: 'AUCUN', permissions: 'AUCUN',
    configuration: 'AUCUN', journal: 'AUCUN', 'kpi-collaborateurs': 'CONSULTATION',
    ia: 'CONSULTATION', chat: 'CONSULTATION',
    messagerie: 'AUCUN', portail: 'AUCUN', aide: 'CONSULTATION',
  },
};

describe('verrou littéral — matrice 14/12/2026 mise à jour audit 18/12/2026 (140 cellules)', () => {
  it('la table littérale couvre exactement les 7 rôles × 20 modules du code', () => {
    expect(Object.keys(MATRICE_14_12_2026).sort()).toEqual([...INTERNES].sort());
    for (const role of Object.keys(MATRICE_14_12_2026)) {
      expect(Object.keys(MATRICE_14_12_2026[role]).sort())
        .toEqual(MODULES_PERMISSIONNABLES.map((m) => m.key).sort());
    }
  });

  it('chaque cellule du code correspond EXACTEMENT à la matrice de référence', () => {
    for (const [role, ligne] of Object.entries(MATRICE_14_12_2026)) {
      for (const [vue, niveau] of Object.entries(ligne)) {
        expect(niveauDefautRole(role, vue)).toBe(niveau);
      }
    }
  });

  it('Direction Générale ≡ Responsable de service (colonnes identiques)', () => {
    expect(DEFAUTS_PAR_ROLE.RESPONSABLE_SERVICE).toEqual(DEFAUTS_PAR_ROLE.DIRECTION_GENERALE);
  });
});

// ─── Invariant éditeur honnête — plafond ≥ défaut sur toute cellule ──────────

describe('plafonds ≥ défauts (l\u2019éditeur ne présente jamais l\u2019héritage comme hors périmètre)', () => {
  it('tout plafond est supérieur ou égal au défaut hérité du rôle', () => {
    for (const role of INTERNES) {
      for (const m of MODULES_PERMISSIONNABLES) {
        expect(ORDRE_NIVEAU[plafondRole(role, m.key)])
          .toBeGreaterThanOrEqual(ORDRE_NIVEAU[niveauDefautRole(role, m.key)]);
      }
    }
  });

  it('les seules extensions (plafond > défaut) sont « aide » pour les 4 rôles de service', () => {
    const extensions: string[] = [];
    for (const role of INTERNES) {
      for (const m of MODULES_PERMISSIONNABLES) {
        if (ORDRE_NIVEAU[plafondRole(role, m.key)] > ORDRE_NIVEAU[niveauDefautRole(role, m.key)]) {
          extensions.push(`${role}·${m.key}`);
        }
      }
    }
    expect(extensions.sort()).toEqual(
      ['ACCUEIL·aide', 'TECHNIQUE·aide', 'COMPTABILITE·aide', 'SANTE·aide'].sort(),
    );
  });
});
