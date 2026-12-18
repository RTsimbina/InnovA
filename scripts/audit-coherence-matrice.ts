/**
 * audit-coherence-matrice.ts — AUDIT ÉTAPE 1 (permissions InnovA, 18/12/2026).
 * Confronte, SANS aucune modification :
 *   1. DEFAUTS_PAR_ROLE (héritage affiché) vs PLAFONDS_PAR_ROLE (plafond Edge) ;
 *   2. la matrice Edge réelle API_PERMISSIONS (route × rôle × méthode) agrégée
 *      PAR MODULE (mapping ROUTE_VUES via vueDeRoute) vs ces plafonds ;
 *   3. les routes Edge sans module (hors matrice individuelle) et les modules
 *      sans route Edge.
 * Direction critique : plafond affiché MODIFICATION mais Edge qui refuse les
 * écritures partout dans le module = droits AFFICHÉS > droits APPLIQUÉS.
 * Sortie : tableaux d'écarts signés (code 1 si écart de type « affiché > appliqué »).
 */
import {
  API_PERMISSIONS,
  matchPermission,
} from '../src/lib/api-permissions';
import { vueDeRoute } from '../src/lib/permissions-utilisateur';
import { DEFAUTS_PAR_ROLE } from '../src/lib/permissions-utilisateur';
import {
  MODULES_PERMISSIONNABLES,
  PLAFONDS_PAR_ROLE,
  plafondRole,
} from '../src/lib/modules-permissionnables';
import { ROLES } from '../src/lib/referentiels';

const ROLES_INTERNES = ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE', 'ACCUEIL', 'TECHNIQUE', 'COMPTABILITE', 'SANTE'];
const MODULES = MODULES_PERMISSIONNABLES.map(m => m.key);

// ─── 1. Défauts vs plafonds ─────────────────────────────────────────────────
console.log('═══ 1. HÉRITAGE AFFICHÉ (DEFAUTS_PAR_ROLE) vs PLAFOND EDGE (PLAFONDS_PAR_ROLE) ═══');
let ecartDefautsPlafonds = 0;
for (const role of ROLES_INTERNES) {
  for (const vue of MODULES) {
    const defaut = DEFAUTS_PAR_ROLE[role]?.[vue] ?? 'AUCUN';
    const plafond = plafondRole(role, vue);
    const ordre = { AUCUN: 0, CONSULTATION: 1, MODIFICATION: 2, ADMINISTRATION: 3 };
    if (ordre[defaut] !== ordre[plafond]) {
      // exception documentée : aide MOD (plafond) > C (défaut) pour les non-admins
      const exceptionDoc = vue === 'aide' && role !== 'ADMINISTRATEUR' && ordre[plafond] > ordre[defaut];
      console.log(`${exceptionDoc ? 'DOC' : 'ECART'} ${role} × ${vue} : défaut=${defaut} plafond=${plafond}`);
      if (!exceptionDoc) ecartDefautsPlafonds++;
    }
  }
}
console.log(ecartDefautsPlafonds === 0 ? '→ défauts = plafonds partout (hors exception « aide » documentée)\n' : `→ ${ecartDefautsPlafonds} écart(s) défauts/plafonds\n`);

// ─── 2. Edge agrégé par module vs plafonds ──────────────────────────────────
console.log('═══ 2. MATRICE EDGE RÉELLE (agrégée par module) vs PLAFONDS AFFICHÉS ═══');
const ordre = { AUCUN: 0, CONSULTATION: 1, MODIFICATION: 2, ADMINISTRATION: 3 } as const;
type Niveau = keyof typeof ordre;

// Agrégat : par module, par rôle — Edge lecture (GET/HEAD) ok ? Edge écriture (autres méthodes) ok ?
const edgeLecture: Record<string, Record<string, boolean>> = {};
const edgeEcriture: Record<string, Record<string, boolean>> = {};
const routesParModule: Record<string, string[]> = {};
const edgeHorsModule: string[] = [];

for (const [prefixe, regle] of Object.entries(API_PERMISSIONS)) {
  const vue = vueDeRoute(prefixe);
  if (!vue) {
    edgeHorsModule.push(prefixe);
    continue;
  }
  routesParModule[vue] = routesParModule[vue] ?? [];
  if (!routesParModule[vue].includes(prefixe)) routesParModule[vue].push(prefixe);
  const perm = regle as { roles: string[]; methods?: Record<string, string[]>; only?: string[]; readOnly?: string[] };
  for (const role of ROLES_INTERNES) {
    edgeLecture[vue] = edgeLecture[vue] ?? {};
    edgeEcriture[vue] = edgeEcriture[vue] ?? {};
    const lect = matchPermission(prefixe, 'GET', role as never).allowed;
    const ecrit = ['POST', 'PUT', 'PATCH', 'DELETE'].some(
      m => matchPermission(prefixe, m, role as never).allowed,
    );
    edgeLecture[vue][role] = (edgeLecture[vue][role] ?? false) || lect;
    edgeEcriture[vue][role] = (edgeEcriture[vue][role] ?? false) || ecrit;
  }
}

console.log('Routes Edge SANS module (hors matrice individuelle — Edge seul arbitre) :', edgeHorsModule.join(', ') || '(aucune)');
console.log('');

let afficheSupApplique = 0;   // critique : affiché > appliqué
let edgeSupPlafond = 0;       // mineur : Edge plus généreux (neutralisé par checkAuth, à lister)

/** Modules dont les routes Edge n'exposent AUCUNE écriture (GET seul) :
 * le plafond ADMINISTRATION/MODIFICATION y signifie « accès complet ». */
const MODULES_SANS_ECRITURE = ['direction', 'ia'];

for (const role of ROLES_INTERNES) {
  for (const vue of MODULES) {
    const plafond = plafondRole(role, vue);
    const defaut = (DEFAUTS_PAR_ROLE[role]?.[vue] ?? 'AUCUN') as Niveau;
    const lectEdge = edgeLecture[vue]?.[role] ?? false;
    const ecrEdge = edgeEcriture[vue]?.[role] ?? false;
    const routes = routesParModule[vue] ?? [];

    // plafond ADMIN/MOD ⇒ Edge doit permettre écriture et lecture sur au moins une route du module
    if (ordre[plafond] >= ordre.MODIFICATION && routes.length > 0 && !MODULES_SANS_ECRITURE.includes(vue)) {
      if (!ecrEdge || !lectEdge) {
        console.log(`AFFICHE>APPLIQUE ${role} × ${vue} (plafond=${plafond}) : Edge écriture=${ecrEdge ? 'oui' : 'NON'} lecture=${lectEdge ? 'oui' : 'NON'} — routes: ${routes.join(' ')}`);
        afficheSupApplique++;
      }
    }
    // plafond CONSULTATION ⇒ Edge doit permettre lecture ; écritures Edge éventuelles = neutralisées par checkAuth mais à recenser
    if (plafond === 'CONSULTATION' && routes.length > 0) {
      if (!lectEdge) {
        console.log(`AFFICHE>APPLIQUE ${role} × ${vue} (plafond=CONSULTATION) : Edge refuse même la lecture — routes: ${routes.join(' ')}`);
        afficheSupApplique++;
      } else if (ecrEdge) {
        console.log(`EDGE>PLAFOND  ${role} × ${vue} (plafond=CONSULTATION) : Edge autorise des écritures quelque part (neutralisées par checkAuth) — routes: ${routes.join(' ')}`);
        edgeSupPlafond++;
      }
    }
    // plafond AUCUN + Edge qui laisse passer quelque chose = incohérence d'affichage (bloquée par checkAuth)
    if (plafond === 'AUCUN' && (lectEdge || ecrEdge)) {
      console.log(`EDGE>PLAFOND  ${role} × ${vue} (plafond=AUCUN) : Edge laisse passer (lecture=${lectEdge}, écriture=${ecrEdge}) — neutralisées par checkAuth — routes: ${routes.join(' ')}`);
      edgeSupPlafond++;
    }
    // défaut non plafonné au même niveau que ce que Edge permet au MINIMUM (lecture) : AUCUN affiché + Edge lecture ok sur routes du module
  }
}
console.log('');
console.log(`BILAN : affiché>appliqué = ${afficheSupApplique} (critique) ; edge>plafond (neutralisé) = ${edgeSupPlafond}`);

// ─── 3. Modules sans route Edge / méthodes Edge sans utilité ────────────────
console.log('');
console.log('═══ 3. MODULES vs ROUTES EDGE ═══');
for (const vue of MODULES) {
  const routes = routesParModule[vue] ?? [];
  console.log(`${vue.padEnd(18)} routes Edge: ${routes.length === 0 ? '(aucune — module menu seul)' : routes.join(' ')}`);
}
process.exit(afficheSupApplique > 0 ? 1 : 0);
