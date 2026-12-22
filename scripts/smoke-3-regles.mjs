// ─────────────────────────────────────────────────────────────────────────────
// smoke-3-regles.mjs — Vérification HTTP RÉELLE des trois règles (prompt §7 :
// « Ne pas se limiter aux tests unitaires : vérifier les API, les contrôles
// d'accès et les parcours frontend »).
//
// Serveur : `next start` (build production) branché sur la base de recette
// locale. Connexions réelles (NextAuth credentials), cookies de session
// réels, appels API réels — aucun mock. Résultat attendu par scénario.
// ─────────────────────────────────────────────────────────────────────────────
const BASE = process.env.BASE ?? 'http://127.0.0.1:3111';
const PWD = 'Recette@2026';
import pg from 'pg';

/** Remise à zéro de l'état de recette (chaque exécution part du même état). */
async function reinitialiserEtat() {
  const c = new pg.Client({
    connectionString: process.env.DATABASE_URL_RECETTE_LOCAL
      ?? 'postgresql://postgres:local-dev-only@127.0.0.1:5433/suivi_recette',
  });
  await c.connect();
  const tech = await c.query(`SELECT id FROM "Utilisateur" WHERE email = 'recette.tech@innova.mg'`);
  // (historique conservé — reset des seules affectations/statuts)
  await c.query(
    `UPDATE "Dossier" SET statut = 'VALIDE', "techniqueAssigneeId" = $1, "santeAssigneeId" = null,
        "retourDestinataireId" = null, "retourMotif" = null, observations = null
      WHERE "numeroDossier" = 'REC-2026-3R-001'`, [tech.rows[0].id]);
  for (const numero of ['REC-2026-3R-002', 'REC-2026-3R-002B']) {
    await c.query(
      `UPDATE "Dossier" SET statut = 'RECU', "techniqueAssigneeId" = null, "santeAssigneeId" = null,
          "retourDestinataireId" = null, "retourMotif" = null, observations = null
        WHERE "numeroDossier" = $1`, [numero]);
  }
  await c.query(`DELETE FROM "Utilisateur" WHERE email LIKE 'recette.cree-par-rs%'`);
  await c.end();
}

const resultats = [];
function rapport(scenario, ok, detail) {
  resultats.push([scenario, ok, detail]);
  console.log(`${ok ? '✅' : '❌'} ${scenario}${detail ? ' — ' + detail : ''}`);
}

async function login(email, password) {
  const csrfRes = await fetch(`${BASE}/api/auth/csrf`);
  const { csrfToken } = await csrfRes.json();
  const cookies = csrfRes.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const body = new URLSearchParams({ csrfToken, email, password, json: 'true' });
  const loginRes = await fetch(`${BASE}/api/auth/callback/credentials`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookies },
    body: body.toString(),
    redirect: 'manual',
  });
  const sessionCookies = loginRes.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const sessionRes = await fetch(`${BASE}/api/auth/session`, { headers: { Cookie: sessionCookies } });
  const session = await sessionRes.json().catch(() => ({}));
  if (!session?.user?.role) throw new Error(`connexion impossible ${email} (${loginRes.status})`);
  return { cookie: sessionCookies, role: session.user.role, id: session.user.id };
}

async function api(cookie, path, method = 'GET', body = undefined) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { Cookie: cookie, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'manual',
  });
  let json = null;
  try { json = await res.json(); } catch { /* HTML */ }
  return { status: res.status, json };
}

// ═════════════════════════════════════════════════════════════════════════════
async function main() {
  console.log(`\n═══ SMOKE TEST HTTP — 3 règles — ${BASE} ═══\n`);
  await reinitialiserEtat();
  const rs = await login('recette.rs@innova.mg', PWD);
  const compta = await login('recette.compta@innova.mg', PWD);
  const dg = await login('recette.dg@innova.mg', PWD);
  const tech1 = await login('recette.tech@innova.mg', PWD);
  const tech2 = await login('recette.tech2@innova.mg', PWD);
  const accueil = await login('recette.accueil@innova.mg', PWD);
  const admin = await login('recette.admin@innova.mg', PWD);
  console.log('rôles connectés :', rs.role, compta.role, dg.role, tech1.role, tech2.role, accueil.role, admin.role, '\n');

  // ── RÈGLE n° 1 ────────────────────────────────────────────────────────────
  // RS appelle une API de gestion des utilisateurs autorisée par la matrice.
  let r = await api(rs.cookie, '/api/utilisateurs');
  rapport('R1 · RS appelle GET /api/utilisateurs (consultation) → autorisé',
    r.status === 200, `HTTP ${r.status}`);

  r = await api(rs.cookie, '/api/utilisateurs', 'POST', {
    email: `recette.cree-par-rs+${Date.now()}@innova.mg`, nom: 'Créé par RS (recette)',
    role: 'TECHNIQUE', password: 'Recette@2026',
  });
  rapport('R1 · RS crée un utilisateur (POST /api/utilisateurs) → autorisé par la matrice',
    r.status === 200 || r.status === 201, `HTTP ${r.status}`);

  r = await api(rs.cookie, '/api/utilisateurs', 'PATCH', {
    id: 'recette-phantome', actif: true,
  });
  rapport('R1 · RS désactivation (PATCH /api/utilisateurs) → autorisé par la matrice (404 si compte inconnu, PAS 403)',
    r.status === 404 || r.status === 200, `HTTP ${r.status} (403 = refus de permission)`);

  // Non-régression : l'éditeur de la matrice reste réservé à l'ADMINISTRATEUR.
  r = await api(rs.cookie, '/api/permissions');
  rapport('R1 · RS consulte /api/permissions (éditeur matrice) → refusé (ADMINISTRATION)', r.status === 403, `HTTP ${r.status}`);

  // ── RÈGLE n° 2 ────────────────────────────────────────────────────────────
  r = await api(compta.cookie, '/api/societes');
  rapport('R2 · Comptabilité consulte les sociétés → autorisé selon sa permission', r.status === 200, `HTTP ${r.status}`);

  r = await api(compta.cookie, '/api/contrats');
  rapport('R2 · Comptabilité consulte les contrats (lecture) → autorisé', r.status === 200, `HTTP ${r.status}`);

  r = await api(compta.cookie, '/api/contrats', 'POST', {
    societeId: 'x', reference: 'REC-COMPTA-INTERDIT', budgetAnnuel: 1,
    dateDebut: '2026-01-01', dateFin: '2026-12-31', statut: 'ACTIF',
  });
  const refusContrat = r.status === 403;
  rapport('R2 · Comptabilité appelle DIRECTEMENT l\'API de création de contrat → refusé côté serveur',
    refusContrat, `HTTP ${r.status} — ${r.json?.erreur ?? ''}`);

  r = await api(compta.cookie, '/api/contrats', 'PUT', { id: 'x', reference: 'y' });
  rapport('R2 · NON-RÉGRESSION : Comptabilité modification de contrat (PUT) → toujours refusée (état appliqué)', r.status === 403, `HTTP ${r.status}`);

  r = await api(dg.cookie, '/api/contrats', 'POST', {
    societeId: 'x', reference: 'REC-DG-OK', budgetAnnuel: 1,
    dateDebut: '2026-01-01', dateFin: '2026-12-31', statut: 'ACTIF',
  });
  rapport('R2 · NON-RÉGRESSION : DG création de contrat → toujours autorisée',
    r.status !== 403, `HTTP ${r.status} (404 société inconnue accepté — le refus de PERMISSION ne s'applique pas)`);

  // ── RÈGLE n° 3 ────────────────────────────────────────────────────────────
  r = await api(dg.cookie, '/api/dossiers?limit=50');
  const totalDossiers = r.json?.dossiers?.length ?? 0;
  rapport('R3 · DG consulte la Table des Dossiers (lecture globale) → autorisée, dossiers visibles',
    r.status === 200 && totalDossiers >= 2, `HTTP ${r.status}, ${totalDossiers} dossier(s)`);

  r = await api(tech1.cookie, '/api/dossiers?limit=50');
  rapport('R3 · TECHNIQUE consulte TOUS les dossiers (y compris non affectés) → lecture globale',
    r.status === 200 && (r.json?.dossiers?.length ?? 0) >= 2, `HTTP ${r.status}, ${r.json?.dossiers?.length ?? 0} dossier(s)`);

  // Détail d'un dossier NON affecté (REC-2026-3R-002 RECU) par un compte
  // sans aucun lien avec lui : lecture globale.
  const liste = await api(dg.cookie, '/api/dossiers?limit=50');
  const dossierRecu = liste.json?.dossiers?.find(d => d.numeroDossier === 'REC-2026-3R-002');
  const dossierValide = liste.json?.dossiers?.find(d => d.numeroDossier === 'REC-2026-3R-001');
  if (dossierRecu) {
    r = await api(compta.cookie, `/api/dossiers/${dossierRecu.id}/detail`);
    rapport('R3 · Comptabilité consulte le DÉTAIL d\'un dossier non affecté (RECU) → autorisé en lecture',
      r.status === 200, `HTTP ${r.status}`);
  }

  // Écriture sur un dossier affecté à un AUTRE collaborateur → refus nominatif.
  if (dossierValide) {
    r = await api(tech2.cookie, `/api/dossiers/${dossierValide.id}`, 'PATCH', { statut: 'EN_COMPTABILITE' });
    rapport('R3 · TECHNIQUE (non affectataire) tente de modifier un dossier assigné à un autre → refusé',
      r.status === 403, `HTTP ${r.status} — ${(r.json?.erreur ?? '').slice(0, 60)}`);

    // DG tente de modifier un dossier → verrou d'étape (consultation seule).
    r = await api(dg.cookie, `/api/dossiers/${dossierRecu?.id ?? 'x'}`, 'PATCH', { priorite: 'URGENTE' });
    rapport('R3 · DG tente de modifier un dossier → refusé (verrou transmetteur / étape)',
      r.status === 403, `HTTP ${r.status}`);

    // Transmission : TECHNIQUE affectataire transmet VALIDE → EN_COMPTABILITE.
    r = await api(tech1.cookie, `/api/dossiers/${dossierValide.id}`, 'PATCH', { statut: 'EN_COMPTABILITE' });
    rapport('R3 · TECHNIQUE affectataire transmet le dossier (VALIDE → EN_COMPTABILITE) → autorisé',
      r.status === 200, `HTTP ${r.status}`);

    // Verrou transmetteur : le TECHNIQUE qui a transmis ne peut plus modifier.
    r = await api(tech1.cookie, `/api/dossiers/${dossierValide.id}`, 'PATCH', { observations: 'tentative après transmission' });
    rapport('R3 · Après transmission : le transmetteur perd ses droits d\'écriture → refusé',
      r.status === 403, `HTTP ${r.status}`);

    // Destinataire : la Comptabilité reçoit les droits de traitement.
    r = await api(compta.cookie, `/api/dossiers/${dossierValide.id}`, 'PATCH', { observations: 'prise en charge compta' });
    rapport('R3 · Destinataire (Comptabilité) reçoit un dossier → ses droits de traitement sont accordés',
      r.status === 200, `HTTP ${r.status}`);

    // NON-RÉGRESSION : Comptabilité ne peut pas faire un retour nommé au
    // gestionnaire (hors périmètre dispatch — garde serveur).
    r = await api(compta.cookie, `/api/dossiers/${dossierValide.id}`, 'PATCH', {
      statut: 'RETOURNE_GESTIONNAIRE', retourDestinataireId: tech1.id, retourMotif: 'tentative hors périmètre',
    });
    rapport('R3 · NON-RÉGRESSION : retour nommé (dispatch) par Comptabilité → refusé (garde dispatch)',
      r.status === 403, `HTTP ${r.status}`);
  }

  // ── Retour OFFICIEL d'un dossier à un utilisateur (circuit VALIDE) ───────
  // VALIDE → RETOURNE_GESTIONNAIRE (retour nommé, motif obligatoire) : le
  // destinataire redevient responsable de l'étape (droits rétablis).
  const dossierB = liste.json?.dossiers?.find(d => d.numeroDossier === 'REC-2026-3R-002B');
  if (dossierB) {
    const etatB = await api(admin.cookie, `/api/dossiers/${dossierB.id}/detail`);
    const statutB = etatB.json?.statut;
    if (statutB === 'RECU') {
      r = await api(admin.cookie, `/api/dossiers/${dossierB.id}`, 'PATCH', { statut: 'EN_ANALYSE' });
      rapport('R3 · ADMIN fait avancer le circuit (RECU → EN_ANALYSE) → autorisé (supervision)',
        r.status === 200, `HTTP ${r.status}`);
    }
    if (statutB === 'RECU' || statutB === 'EN_ANALYSE') {
      r = await api(admin.cookie, `/api/dossiers/${dossierB.id}`, 'PATCH', { statut: 'VALIDE' });
      rapport('R3 · ADMIN fait avancer le circuit (→ VALIDE) → autorisé (supervision)',
        r.status === 200, `HTTP ${r.status}`);
    }
    r = await api(admin.cookie, `/api/dossiers/${dossierB.id}`, 'PATCH', {
      statut: 'RETOURNE_GESTIONNAIRE',
      retourDestinataireId: tech1.id, retourMotif: 'Retour officiel de recette — compléments requis',
    });
    rapport('R3 · Dossier officiellement retourné au gestionnaire → transition autorisée',
      r.status === 200, `HTTP ${r.status} — ${(r.json?.erreur ?? '').slice(0, 60)}`);
    r = await api(tech1.cookie, `/api/dossiers/${dossierB.id}`, 'PATCH', { priorite: 'URGENTE', motifPriorite: 'recette' });
    rapport('R3 · Après retour officiel : les droits du destinataire (TECHNIQUE) sont rétablis → autorisé',
      r.status === 200, `HTTP ${r.status} — ${(r.json?.erreur ?? '').slice(0, 60)}`);
  }

  // Circuit complet ACCUEIL : transmission RECU → EN_ANALYSE puis verrou.
  if (dossierRecu) {
    r = await api(accueil.cookie, `/api/dossiers/${dossierRecu.id}`, 'PATCH', {
      statut: 'EN_ANALYSE', santeAssigneeId: null,
    });
    rapport('R3 · ACCUEIL transmet le dossier reçu (RECU → EN_ANALYSE) → autorisé', r.status === 200, `HTTP ${r.status}`);
    r = await api(accueil.cookie, `/api/dossiers/${dossierRecu.id}`, 'PATCH', { observations: 'tentative après transmission accueil' });
    rapport('R3 · Après transmission : ACCUEIL ne peut plus modifier → refusé (verrou transmetteur)',
      r.status === 403, `HTTP ${r.status}`);
  }

  // ── SYNTHÈSE ──────────────────────────────────────────────────────────────
  const echecs = resultats.filter(([, ok]) => !ok);
  console.log(`\n═══ ${resultats.length - echecs.length}/${resultats.length} scénarios HTTP conformes ═══`);
  if (echecs.length) {
    console.log('ÉCHECS :');
    for (const [s, , d] of echecs) console.log(`  - ${s} (${d})`);
    process.exitCode = 1;
  }
}

main().catch((e) => { console.error('FATAL', e); process.exitCode = 1; });
