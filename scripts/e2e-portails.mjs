#!/usr/bin/env node
/**
 * e2e-portails.mjs — E2E des TROIS portails externes (limitation A — PR #26 §5.1).
 * ─────────────────────────────────────────────────────────────────────────────
 * Boîte noire : login NextAuth réel (CSRF + credentials), pages HTML et API
 * appelées exactement comme le navigateur, aucune requête directe en base.
 * Vérifie les parcours métier ET l'isolation des données dans les parcours réels.
 *
 * Prérequis :
 *   - serveur Next.js démarré sur la base de RECETTE (port param, défaut 3000) ;
 *   - comptes de démonstration créés par `SEED_DEMO=OUI npx tsx prisma/seed-demo.ts`
 *     (mot de passe externe à la création : Contact@2026 — environnements de
 *     test uniquement, jamais de comptes ni données de production).
 *
 * Usage : node scripts/e2e-portails.mjs [port]
 * Sortie : résumé PASS/FAIL par scénario + JSON (RESULTATS_E2E_PORTAILS).
 */
import { writeFileSync } from 'node:fs';

const PORT = process.argv[2] || '3000';
const BASE = `http://localhost:${PORT}`;
const MDP_EXTERNE = 'Contact@2026';

const ASSURES = ['portail.sanlam@innova.mg', 'portail.telma@innova.mg'];
const ENTREPRISES = ['contact.sanlam@sanlam.mg', 'contact.telma@sanlam.mg'.replace('sanlam.mg', 'telma.mg')];
const PRESTATAIRES = ['contact@clinique-saintemarie.mg', 'facturation@hopital-principal.mg'];

const resultats = [];
function reporter(scenario, attendu, obtenu, ok) {
  resultats.push({ scenario, attendu, obtenu: String(obtenu).slice(0, 300), verdict: ok ? 'PASS' : 'FAIL' });
  console.log(`${ok ? '✅' : '❌'} ${scenario} — attendu ${attendu}, obtenu ${String(obtenu).slice(0, 140)}`);
}

async function login(email, password) {
  const csrfRes = await fetch(`${BASE}/api/auth/csrf`);
  const csrf = await csrfRes.json();
  const csrfCookie = csrfRes.headers.get('set-cookie')?.split(';')[0] ?? '';
  const body = new URLSearchParams({ csrfToken: csrf.csrfToken, email, password, json: 'true' });
  const res = await fetch(`${BASE}/api/auth/callback/credentials`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: csrfCookie },
    body: body.toString(),
    redirect: 'manual',
  });
  const setCookie = res.headers.getSetCookie?.() ?? [res.headers.get('set-cookie')].filter(Boolean);
  const session = setCookie.map((c) => c.split(';')[0]).find((c) => /session|token/i.test(c));
  return session ?? null;
}

async function get(session, path) {
  const res = await fetch(`${BASE}${path}`, { headers: { Cookie: session ?? '' } });
  const texte = await res.text();
  let json = null;
  try { json = JSON.parse(texte); } catch { /* HTML */ }
  return { status: res.status, json, html: json ? null : texte };
}

async function post(session, path, data) {
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: session ?? '' },
    body: JSON.stringify(data),
  });
  let json = null;
  try { json = await res.json(); } catch { /* HTML */ }
  return { status: res.status, json };
}

const numeros = (list) => (list ?? []).map((d) => d.numeroDossier).sort();
const inter = (a, b) => a.filter((x) => b.includes(x));

// ─── A. PORTAIL ASSURÉ ───────────────────────────────────────────────────────
console.log('\n═══ PORTAIL ASSURÉ ═══');
const sessA = {};
for (const email of ASSURES) {
  sessA[email] = await login(email, MDP_EXTERNE);
  reporter(`A1 Login assuré ${email}`, 'cookie session', sessA[email] ? 'obtenu' : 'AUCUN', !!sessA[email]);
}
const pageA = await get(sessA[ASSURES[0]], '/portail');
reporter('A2 Page /portail rendue (assuré connecté)', '200 HTML', `${pageA.status} ${pageA.html ? pageA.html.length + ' octets' : ''}`,
  pageA.status === 200 && typeof pageA.html === 'string' && pageA.html.includes('html'));

const rA = await get(sessA[ASSURES[0]], '/api/portail-client');
const dataA = rA.json;
reporter('A3.1 API portail-client : 200 + type PORTAIL_CLIENT', '200/PORTAIL_CLIENT', `${rA.status}/${dataA?.type}`, rA.status === 200 && dataA?.type === 'PORTAIL_CLIENT');
const dossiersA = numeros(dataA?.dossiers);
reporter('A3.2 Ses propres dossiers visibles (dossiers DEM-PORT)', '≥ 2 DEM-PORT', dossiersA.filter((n) => n.startsWith('DEM-PORT-')).length,
  dossiersA.filter((n) => n.startsWith('DEM-PORT-')).length >= 2);
const payesA = (dataA?.dossiers ?? []).filter((d) => d.statut === 'PAYE' && d.montantPaye);
reporter('A3.3 Remboursements consultables (montant payé présent)', '≥ 1 PAYE avec montantPaye', payesA.length, payesA.length >= 1);
const familleA = (dataA?.famille ?? []).map((m) => `${m.nom} ${m.prenom}`);
const nssMasque = String(dataA?.assure?.nSS ?? '').includes('•') || String(dataA?.assure?.nSS ?? '') === '—';
reporter('A3.4 Ayants droit autorisés consultables (sans NSS complet)', '≥ 2 membres famille + nSS masqué (•)',
  `${familleA.length} membres, nSS ${nssMasque ? 'masqué' : String(dataA?.assure?.nSS).slice(0, 4) + '…'}`,
  familleA.length >= 2 && nssMasque);

// Isolation : les bénéficiaires des dossiers renvoyés appartiennent à SA famille
const beneficiairesA = [...new Set((dataA?.dossiers ?? []).map((d) => d.beneficiaire))];
reporter('A4.1 Isolation famille : dossiers limités à sa famille', 'bénéficiaires ⊂ famille + lui',
  beneficiairesA.join(', ').slice(0, 120),
  beneficiairesA.every((b) => familleA.some((f) => b.includes(f.split(' ')[0])) || String(dataA?.assure?.nom) && b.includes(String(dataA.assure.nom))));

// Deux assurés de sociétés différentes : aucune intersection de dossiers
const rA2 = await get(sessA[ASSURES[1]], '/api/portail-client');
const dossA1 = numeros(rA.json?.dossiers);
const dossA2 = numeros(rA2.json?.dossiers);
reporter('A4.2 Isolation entre deux assurés : intersection vide', '0 dossier commun', inter(dossA1, dossA2).length, inter(dossA1, dossA2).length === 0);

// Tentative d'accès direct à une autre société par l'API de recherche (réservée interne)
const gardeA = await post(sessA[ASSURES[0]], '/api/portail', { query: 'DOS-2026' });
reporter('A5 Recherche globale /api/portail refusée à un assuré', '403', String(gardeA.status), gardeA.status === 403);

// Manipulation : id d'assuré/société en paramètre — l'API n'accepte AUCUNE identité fournie
const manipA = await get(sessA[ASSURES[0]], '/api/portail-client?assureId=autre&societeId=autre');
reporter('A6 Paramètres d\'identité forgés ignorés (périmètre issu du token seul)', 'même réponse que sans paramètre',
  manipA.status === 200 && JSON.stringify(numeros(manipA.json?.dossiers)) === JSON.stringify(dossA1) ? 'identiques' : 'différentes',
  manipA.status === 200 && JSON.stringify(numeros(manipA.json?.dossiers)) === JSON.stringify(dossA1));

// ─── B. PORTAIL ENTREPRISE ───────────────────────────────────────────────────
console.log('\n═══ PORTAIL ENTREPRISE ═══');
const sessB = {};
for (const email of ENTREPRISES) {
  sessB[email] = await login(email, MDP_EXTERNE);
  reporter(`B1 Login entreprise ${email}`, 'cookie session', sessB[email] ? 'obtenu' : 'AUCUN', !!sessB[email]);
}
const rB1 = await get(sessB[ENTREPRISES[0]], '/api/portail-client');
reporter('B2 Vue entreprise : 200 + type CONTACT_ENTREPRISE', '200/CONTACT_ENTREPRISE', `${rB1.status}/${rB1.json?.type}`,
  rB1.status === 200 && rB1.json?.type === 'CONTACT_ENTREPRISE');
const rB2 = await get(sessB[ENTREPRISES[1]], '/api/portail-client');
const dossB1 = numeros(rB1.json?.dossiers);
const dossB2 = numeros(rB2.json?.dossiers);
reporter('B3.1 Dossiers des salariés visibles', '≥ 1 dossier par société', `${dossB1.length} / ${dossB2.length}`, dossB1.length >= 1 && dossB2.length >= 1);
reporter('B3.2 Isolation inter-sociétés : intersection vide', '0 dossier commun', inter(dossB1, dossB2).length, inter(dossB1, dossB2).length === 0);
const socB1 = rB1.json?.societe?.nom ?? rB1.json?.societe;
reporter('B3.3 Société renvoyée = SA société', 'nom non vide', socB1 ?? '—', !!socB1);
const gardeB = await post(sessB[ENTREPRISES[0]], '/api/portail', { query: 'DOS-2026' });
reporter('B4 Recherche globale /api/portail refusée à une entreprise', '403', String(gardeB.status), gardeB.status === 403);
const manipB = await get(sessB[ENTREPRISES[0]], '/api/portail-client?societeId=autre-societe');
reporter('B5 Paramètre société forgé ignoré', 'réponse identique à la sienne',
  manipB.status === 200 && JSON.stringify(numeros(manipB.json?.dossiers)) === JSON.stringify(dossB1) ? 'identiques' : 'différentes',
  manipB.status === 200 && JSON.stringify(numeros(manipB.json?.dossiers)) === JSON.stringify(dossB1));

// ─── C. PORTAIL PRESTATAIRE ──────────────────────────────────────────────────
console.log('\n═══ PORTAIL PRESTATAIRE ═══');
const sessC = {};
for (const email of PRESTATAIRES) {
  sessC[email] = await login(email, MDP_EXTERNE);
  reporter(`C1 Login prestataire ${email}`, 'cookie session', sessC[email] ? 'obtenu' : 'AUCUN', !!sessC[email]);
}
const pageC = await get(sessC[PRESTATAIRES[0]], '/portail-prestataire');
reporter('C2 Page /portail-prestataire rendue', '200 HTML', `${pageC.status}`, pageC.status === 200);
const rC = await get(sessC[PRESTATAIRES[0]], '/api/portail-prestataire');
reporter('C3 Dashboard prestataire : 200 + fiche propre', '200 + nom prestataire', `${rC.status} ${rC.json?.prestataire?.nom ?? ''}`,
  rC.status === 200 && !!rC.json?.prestataire?.nom);
const fC1 = await get(sessC[PRESTATAIRES[0]], '/api/portail-prestataire/factures');
const fC2 = await get(sessC[PRESTATAIRES[1]], '/api/portail-prestataire/factures');
reporter('C4.1 Factures : accès autorisé pour les deux prestataires', '200/200', `${fC1.status}/${fC2.status}`, fC1.status === 200 && fC2.status === 200);
const numsC1 = (fC1.json?.factures ?? fC1.json?.dossiers ?? []).map((x) => x.numeroDossier ?? x.numeroFacture ?? x.id).sort();
const numsC2 = (fC2.json?.factures ?? fC2.json?.dossiers ?? []).map((x) => x.numeroDossier ?? x.numeroFacture ?? x.id).sort();
const croisement = inter(numsC1, numsC2);
reporter('C4.2 Isolation prestataires : aucune facture/dossier partagé', '0 élément commun', croisement.length, croisement.length === 0);
const aC = await get(sessC[PRESTATAIRES[0]], '/api/portail-prestataire/actes');
reporter('C5 Actes et dossiers en cours : 200', '200', String(aC.status), aC.status === 200);
const gardeC = await post(sessC[PRESTATAIRES[0]], '/api/portail', { query: 'DOS-2026' });
reporter('C6 Recherche globale /api/portail refusée à un prestataire', '403', String(gardeC.status), gardeC.status === 403);

// ─── D. Gardes transverses ───────────────────────────────────────────────────
console.log('\n═══ GARDES TRANSVERSES ═══');
const sansSession = await get(null, '/api/portail-client');
reporter('D1 Sans session : /api/portail-client refusé', '401', String(sansSession.status), sansSession.status === 401);
const sansSessionP = await get(null, '/api/portail-prestataire');
reporter('D2 Sans session : /api/portail-prestataire refusé', '401', String(sansSessionP.status), sansSessionP.status === 401);
const roleCroise = await get(sessA[ASSURES[0]], '/api/portail-prestataire');
reporter('D3 Assuré → API prestataire : rôle refusé (fail-closed)', '403/404', String(roleCroise.status), [403, 404].includes(roleCroise.status));

// ─── Bilan ───────────────────────────────────────────────────────────────────
const echecs = resultats.filter((r) => r.verdict === 'FAIL').length;
console.log(`\n═══ E2E PORTAILS : ${resultats.length - echecs}/${resultats.length} PASS ═══`);
writeFileSync('/home/z/my-project/e2e-portails-resultats.json', JSON.stringify(resultats, null, 2));
process.exit(echecs > 0 ? 1 : 0);
