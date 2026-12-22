#!/usr/bin/env node
/* Recette API réelle — Assistant IA (vue intelligente).
 * Chaîne : login NextAuth (cookie __Secure-/__Host- selon env) →
 * GET /api/assistant/suggestions (FAQ + dynamiques) →
 * POST /api/assistant (exécution réelle) → gardes d'autorisation.
 * Usage : node scripts/smoke-assistant.mjs [port]
 */
import { readFileSync, writeFileSync } from 'node:fs';

const PORT = process.argv[2] || '3000';
const BASE = `http://localhost:${PORT}`;
const MDP = 'InnovA@2026';

const COMPTES = [
  { email: 'recette.dg@innova.mg', role: 'DG' },
  { email: 'recette.rs@innova.mg', role: 'RS (TECHNIQUE)' },
  { email: 'recette.compta@innova.mg', role: 'COMPTABILITE' },
  { email: 'recette.admin@innova.mg', role: 'ADMINISTRATEUR' },
  { email: 'recette.accueil@innova.mg', role: 'ACCUEIL' },
];

async function login(email, password) {
  // 1. CSRF
  const csrfRes = await fetch(`${BASE}/api/auth/csrf`);
  const csrf = await csrfRes.json();
  const csrfCookie = csrfRes.headers.get('set-cookie')?.split(';')[0] ?? '';
  // 2. Callback credentials (NextAuth v4 : form-encoded, json:true via cookie)
  const body = new URLSearchParams({
    csrfToken: csrf.csrfToken,
    email,
    password,
    json: 'true',
  });
  const res = await fetch(`${BASE}/api/auth/callback/credentials`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: csrfCookie },
    body: body.toString(),
    redirect: 'manual',
  });
  const setCookie = res.headers.getSetCookie?.() ?? [res.headers.get('set-cookie')].filter(Boolean);
  const sessionCookie = setCookie.map((c) => c.split(';')[0]).find((c) => /session|token/i.test(c));
  return sessionCookie ?? null;
}

async function get(session, path) {
  const res = await fetch(`${BASE}${path}`, { headers: session ? { Cookie: session } : {} });
  let json = null;
  try { json = await res.json(); } catch { /* html */ }
  return { status: res.status, json };
}

async function post(session, path, data) {
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: session ?? '' },
    body: JSON.stringify(data),
  });
  let json = null;
  try { json = await res.json(); } catch { /* html */ }
  return { status: res.status, json };
}

const resultats = [];
function reporter(scenario, attendu, obtenu, ok) {
  resultats.push({ scenario, attendu, obtenu, ok: ok ? 'PASS' : 'FAIL' });
  console.log(`${ok ? '✅' : '❌'} ${scenario} — attendu ${attendu}, obtenu ${obtenu}`);
}

const sessions = {};
for (const { email, role } of COMPTES) {
  sessions[role] = await login(email, MDP);
  reporter(`Login ${role}`, 'cookie session', sessions[role] ? 'obtenu' : 'AUCUN', !!sessions[role]);
}

// ─── 1. Suggestions par rôle ─────────────────────────────────────────────────
for (const { role } of COMPTES) {
  const { status, json } = await get(sessions[role], '/api/assistant/suggestions');
  const groupes = json ? ['faq', 'activites', 'alertes', 'rapports'] : [];
  const complets = json && groupes.every((g) => Array.isArray(json[g]));
  reporter(`Suggestions ${role} — GET 200 + 4 groupes`, '200 + faq/activites/alertes/rapports',
    `${status}${json ? ` faq=${json.faq?.length} act=${json.activites?.length} alertes=${json.alertes?.length} rap=${json.rapports?.length} role=${json.role}` : ''}`,
    status === 200 && complets);
}

// ─── 2. Contenu réellement calculé (données réelles de la base recette) ──────
const dg = await get(sessions['DG'], '/api/assistant/suggestions');
const dgAlertesIds = dg.json.alertes.map((s) => s.questionId);
console.log('   DG alertes :', dgAlertesIds.join(', ') || '(aucune)');
console.log('   DG activités :', dg.json.activites.map((s) => s.questionId).join(', ') || '(aucune)');
const rs = await get(sessions['RS (TECHNIQUE)'], '/api/assistant/suggestions');
console.log('   RS activités :', rs.json.activites.map((s) => s.questionId).join(', ') || '(aucune)');
const rsIds = [...rs.json.activites, ...rs.json.alertes].map((s) => s.questionId);
reporter('RS : suggestions limitées au catalogue RS_ (périmètre service)',
  'tous les ids préfixés RS_', rsIds.filter((id) => !id.startsWith('RS_')).join(',') || 'OK',
  rsIds.every((id) => id.startsWith('RS_')));
const compta = await get(sessions['COMPTABILITE'], '/api/assistant/suggestions');
console.log('   COMPTA activités :', compta.json.activites.map((s) => s.questionId).join(', ') || '(aucune)');

// ─── 3. Exécution réelle d'une question via une suggestion ───────────────────
const questionDg = dg.json.faq[0]?.questionId ?? 'DG_VUE_ENSEMBLE';
const ex1 = await post(sessions['DG'], '/api/assistant', { questionId: questionDg, params: {} });
reporter(`DG exécute ${questionDg}`, '200 + résultat typé',
  `${ex1.status} type=${ex1.json?.type} titre=${ex1.json?.titre ?? '—'}`,
  ex1.status === 200 && !!ex1.json?.type && !!ex1.json?.synthese);

const questionRs = rs.json.faq[0]?.questionId ?? 'RS_SERVICE_PERIMETRE';
const ex2 = await post(sessions['RS (TECHNIQUE)'], '/api/assistant', { questionId: questionRs, params: {} });
reporter(`RS exécute ${questionRs}`, '200 + résultat typé',
  `${ex2.status} type=${ex2.json?.type} synthèse=${(ex2.json?.synthese ?? '').slice(0, 70)}`,
  ex2.status === 200 && !!ex2.json?.type);

// ─── 4. Gardes d'autorisation ────────────────────────────────────────────────
const garde1 = await post(sessions['COMPTABILITE'], '/api/assistant', { questionId: 'DG_DOSSIERS_RETARD', params: {} });
reporter('COMPTABILITE → question DG refusée', '403', String(garde1.status), garde1.status === 403);
const garde2 = await get(null, '/api/assistant/suggestions');
reporter('Sans session → suggestions refusées', '401', String(garde2.status), garde2.status === 401);
const garde3 = await post(sessions['ACCUEIL'], '/api/assistant', { questionId: 'INVENTEE_PAR_LE_CLIENT', params: {} });
reporter('Question inconnue refusée', '404', String(garde3.status), garde3.status === 404);
// RS tente une question DG (rôle ≠ rôle) — même périmètre DG=RS côté matrice,
// mais le catalogue reste strictement par rôle dans l'assistant.
const garde4 = await post(sessions['RS (TECHNIQUE)'], '/api/assistant', { questionId: 'DG_VUE_ENSEMBLE', params: {} });
reporter('RS → question DG refusée (catalogue par rôle)', '403', String(garde4.status), garde4.status === 403);

// ─── 5. Non-régression : le catalogue 10 × 20 est servi ──────────────────────
const catDg = await get(sessions['DG'], '/api/assistant');
reporter('Catalogue DG : 20 questions', 'total=20', `total=${catDg.json?.total}`, catDg.json?.total === 20);
const catRs = await get(sessions['RS (TECHNIQUE)'], '/api/assistant');
reporter('Catalogue RS : 20 questions', 'total=20', `total=${catRs.json?.total}`, catRs.json?.total === 20);

const echecs = resultats.filter((r) => r.ok === 'FAIL').length;
console.log(`\n═══ SMOKE ASSISTANT : ${resultats.length - echecs}/${resultats.length} PASS ═══`);
writeFileSync('/home/z/my-project/smoke-assistant-resultats.json', JSON.stringify(resultats, null, 2));
process.exit(echecs > 0 ? 1 : 0);
