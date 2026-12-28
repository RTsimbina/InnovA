/**
 * verdict-edge.ts — Verdict du pare-feu Edge (matchPermission) pour
 * /api/permissions/mes-permissions, rôle par rôle.
 * Preuve : la route des niveaux effectifs est autorisée pour TOUS les rôles
 * internes (entrée dédiée, préfixe plus long que /api/permissions) — aucun
 * 403 Edge possible sur le chargement des niveaux.
 * Exécution : ./node_modules/.bin/tsx scripts/verdict-edge.ts (depuis le dépôt)
 */
import { matchPermission } from '../src/lib/api-permissions';

for (const role of ['ACCUEIL', 'TECHNIQUE', 'COMPTABILITE', 'SANTE', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE', 'ADMINISTRATEUR']) {
  const r = matchPermission('/api/permissions/mes-permissions', 'GET', role as Parameters<typeof matchPermission>[2]);
  console.log(`${role.padEnd(20)} → allowed=${r.allowed} status=${r.status} « ${r.error} »`);
}
