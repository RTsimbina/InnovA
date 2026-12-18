/**
 * coherence-matrice.test.ts — Verrou permanent de l'audit des permissions
 * (18/12/2026). Garantit que les droits AFFICHÉS (plafonds/défauts de la
 * matrice individuelle) correspondent EXACTEMENT aux droits APPLIQUÉS par le
 * pare-feu Edge (api-permissions) :
 *   1. l'héritage (DEFAUTS_PAR_ROLE) ne dépasse jamais le plafond Edge
 *      (hors exception « aide » documentée — extension par surcharge) ;
 *   2. pour chaque rôle × module : un plafond ≥ MODIFICATION exige que le
 *      Edge autorise réellement une écriture dans le module (ou que le module
 *      n'offre aucune route d'écriture à aucun rôle) ; un plafond CONSULTATION
 *      exige une lecture Edge et n'admet des écritures que conversationnelles
 *      (POST ≡ lecture — EXCEPTIONS_LECTURE) ; un plafond AUCUN exige le refus
 *      Edge total du module ;
 *   3. toute route Edge HORS module (vueDeRoute = null) doit figurer dans la
 *      liste documentée des exceptions (espaces personnels, portails,
 *      infrastructure) — garde anti-contournement : une nouvelle route oubliée
 *      dans le mapping de matrice casse ce test au lieu d'échapper aux
 *      surcharges individuelles (incohérence I-1 : /api/reporting).
 */
import { describe, it, expect } from 'vitest';
import { API_PERMISSIONS, matchPermission } from './api-permissions';
import { vueDeRoute, niveauRequis, DEFAUTS_PAR_ROLE } from './permissions-utilisateur';
import {
  MODULES_PERMISSIONNABLES,
  PLAFONDS_PAR_ROLE,
  plafondRole,
} from './modules-permissionnables';

const INTERNES = ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE', 'ACCUEIL', 'TECHNIQUE', 'COMPTABILITE', 'SANTE'] as const;
type Role = (typeof INTERNES)[number];
const MODULES = MODULES_PERMISSIONNABLES.map(m => m.key);
const ORDRE: Record<string, number> = { AUCUN: 0, CONSULTATION: 1, MODIFICATION: 2, ADMINISTRATION: 3 };

/** Routes Edge documentées HORS matrice individuelle (aucune surcharge). */
const ROUTES_EDGE_HORS_MODULE_DOCUMENTEES = [
  '/api/portail-client',       // portails externes : isolation par liaison serveur
  '/api/portail-client/export',
  '/api/portail-prestataire',  // identité prestataire résolue côté serveur (JWT)
  '/api/notifications',        // strictement personnelles (destinataireId = JWT)
  '/api/annuaire',             // annuaire minimal (noms de comptes actifs)
  '/api/tableau-de-bord',      // espace personnel « Mon tableau de bord » (JWT)
  '/api/kpi/ma-performance',   // espace personnel KPI (JWT)
  '/api/mail/send',            // infrastructure machine (Bearer)
  '/api/mail/process',         // infrastructure machine (Bearer)
  '/api/sante/verifier-assure',// utilitaire de lecture du flux de création de dossier
  '/api/profil',               // espace personnel (avatar, mot de passe)
  '/api/permissions',          // administration de la matrice (Edge: ADMIN seul)
  '/api/permissions/mes-permissions', // niveaux EFFECTIFS du compte connecté
];

/** Modules dont les routes Edge n'exposent AUCUNE écriture (lecture seule). */
const MODULES_SANS_ECRITURE = ['direction', 'ia'];

/** Méthodes d'écriture conversationnelles traitées comme lecture côté Node. */
const ECRITURES_CONVERSATIONNELLES = ['/api/assistant', '/api/portail'];

// Agrégat Edge par module × rôle (calculé une fois pour tous les tests).
const edgeLecture: Record<string, Record<string, boolean>> = {};
const edgeEcriture: Record<string, Record<string, boolean>> = {};
const routesParModule: Record<string, string[]> = {};
const routesEdgeHorsModule: string[] = [];

for (const [prefixe] of Object.entries(API_PERMISSIONS)) {
  const vue = vueDeRoute(prefixe);
  if (!vue) {
    routesEdgeHorsModule.push(prefixe);
    continue;
  }
  routesParModule[vue] = routesParModule[vue] ?? [];
  routesParModule[vue].push(prefixe);
  for (const role of INTERNES) {
    edgeLecture[vue] = edgeLecture[vue] ?? {};
    edgeEcriture[vue] = edgeEcriture[vue] ?? {};
    const lect = matchPermission(prefixe, 'GET', role).allowed;
    const ecrit = ['POST', 'PUT', 'PATCH', 'DELETE'].some(m => matchPermission(prefixe, m, role).allowed);
    edgeLecture[vue][role] = (edgeLecture[vue][role] ?? false) || lect;
    edgeEcriture[vue][role] = (edgeEcriture[vue][role] ?? false) || ecrit;
  }
}

describe('cohérence Edge ↔ matrice individuelle (audit 18/12/2026 — verrou permanent)', () => {
  it('toute route Edge hors module figure dans la liste documentée des exceptions', () => {
    expect(routesEdgeHorsModule.sort()).toEqual([...ROUTES_EDGE_HORS_MODULE_DOCUMENTEES].sort());
  });

  it('l\u2019héritage (défauts) ne dépasse JAMAIS le plafond Edge (hors exception « aide »)', () => {
    for (const role of INTERNES) {
      for (const vue of MODULES) {
        const defaut = DEFAUTS_PAR_ROLE[role]?.[vue] ?? 'AUCUN';
        const plafond = plafondRole(role, vue);
        expect(ORDRE[defaut]).toBeLessThanOrEqual(ORDRE[plafond]);
        if (defaut !== plafond) {
          // Seule extension par surcharge documentée : les guides (modèle GuideAide).
          expect(`${role}/${vue}`).toBe(`${role}/aide`);
        }
      }
    }
  });

  it('un plafond ≥ MODIFICATION correspond à une écriture Edge réelle (ou à un module sans écriture)', () => {
    for (const role of INTERNES) {
      for (const vue of MODULES) {
        const plafond = plafondRole(role, vue);
        if (ORDRE[plafond] < ORDRE.MODIFICATION) continue;
        const routes = routesParModule[vue] ?? [];
        // Module sans route sous matrice (ex. « permissions » : /api/permissions
        // est hors matrice par design, gardé par le Edge ADMIN-seul) — le
        // niveau n'y porte que le menu ; rien à confronter au Edge.
        if (routes.length === 0) continue;
        const lectEdge = edgeLecture[vue]?.[role] ?? false;
        const ecrEdge = edgeEcriture[vue]?.[role] ?? false;
        const moduleSansEcriture = MODULES_SANS_ECRITURE.includes(vue);
        // Affiché ≥ modification ⇒ le Edge doit laisser écrire quelque part…
        expect(String(lectEdge), `${role}/${vue} lecture Edge`).toBe('true');
        if (!moduleSansEcriture) {
          // …sauf si le module n'offre aucune écriture à QUI QUE CE SOIT
          // (direction = /api/kpis GET seul, ia = GET seul) : le niveau
          // ADMINISTRATION/MODIFICATION y signifie « accès complet ».
          expect(String(ecrEdge), `${role}/${vue} écriture Edge`).toBe('true');
        }
        void routes;
      }
    }
  });

  it('un plafond CONSULTATION correspond à une lecture Edge et n\u2019admet que des écritures conversationnelles', () => {
    for (const role of INTERNES) {
      for (const vue of MODULES) {
        const plafond = plafondRole(role, vue);
        if (plafond !== 'CONSULTATION') continue;
        expect(String(edgeLecture[vue]?.[role] ?? false), `${role}/${vue} lecture Edge`).toBe('true');
        if (edgeEcriture[vue]?.[role]) {
          // Toute écriture Edge admise sous un plafond CONSULTATION doit être
          // conversationnelle (POST ≡ lecture côté matrice Node) :
          const routesEcriture = (routesParModule[vue] ?? []).filter(
            (p) => ['POST', 'PUT', 'PATCH', 'DELETE'].some((m) => matchPermission(p, m, role).allowed),
          );
          for (const p of routesEcriture) {
            expect(ECRITURES_CONVERSATIONNELLES.some((e) => p.startsWith(e))).toBe(true);
          }
        }
      }
    }
  });

  it('un plafond AUCUN correspond à un refus Edge total du module', () => {
    for (const role of INTERNES) {
      for (const vue of MODULES) {
        if (plafondRole(role, vue) !== 'AUCUN') continue;
        expect(String(edgeLecture[vue]?.[role] ?? false), `${role}/${vue} lecture Edge`).toBe('false');
        expect(String(edgeEcriture[vue]?.[role] ?? false), `${role}/${vue} écriture Edge`).toBe('false');
      }
    }
  });

  it('PLAFONDS_PAR_ROLE couvre les 7 rôles internes et chaque ligne couvre les 19 modules (hors ADMIN = branche par défaut)', () => {
    expect(Object.keys(PLAFONDS_PAR_ROLE).sort()).toEqual([...INTERNES].sort());
    for (const role of INTERNES) {
      if (role === 'ADMINISTRATEUR') continue; // vide = ADMINISTRATION partout
      expect(Object.keys(PLAFONDS_PAR_ROLE[role]).sort()).toEqual([...MODULES].sort());
    }
  });

  it('I-1 : /api/reporting est sous matrice — le niveau requis y est évalué', () => {
    expect(vueDeRoute('/api/reporting/rapport')).toBe('reporting');
    expect(niveauRequis('/api/reporting/rapport', 'GET')).toBe('CONSULTATION');
    expect(niveauRequis('/api/reporting/rapport', 'POST')).toBe('MODIFICATION');
    expect(matchPermission('/api/reporting/rapport', 'GET', 'COMPTABILITE').allowed).toBe(true);
    expect(matchPermission('/api/reporting/rapport', 'GET', 'ACCUEIL').allowed).toBe(false);
  });

  it('I-4 : SANTE lit les alertes IA du détail de dossier', () => {
    expect(matchPermission('/api/alertes', 'GET', 'SANTE').allowed).toBe(true);
  });
});
