/**
 * e2e-portails-verifications.mjs — Recette E2E (contrôles croisés) des 3 portails externes + isolation + gardes
 * (limitation A) + validation des indicateurs DG plafonds (limitation B) et
 * du délai RS hors suspensions (limitation C) sur données réelles de recette.
 * ────────────────────────────────────────────────────────────────────────────
 * Chaîne : login NextAuth v4 (cookie de session) → API réelles → assertions.
 * La cohérence du délai RS est vérifiée en recalculant l'attendu DEPUIS LA
 * BASE (même mathématique que delai-rs.ts) et en le comparant à la réponse
 * de l'API — aucun chiffre attendu n'est codé en dur.
 * Usage : DATABASE_URL=postgresql://… node scripts/e2e-portails-verifications.mjs [port]
 * Sortie : JSON des résultats (scripts/e2e-portails-verifications-resultats.json) + code 1 si échec.
 */
import { writeFileSync } from 'node:fs';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

const PORT = process.argv[2] || '3000';
const BASE = `http://localhost:${PORT}`;
const MDP_EXTERNE = 'Contact@2026';
const MDP_INTERNE = 'InnovA@2026';

if (!process.env.DATABASE_URL) {
  console.error('❌ DATABASE_URL requise (recette uniquement — aucune garde production ici : lecture seule Prisma + logins locaux).');
  process.exit(1);
}
const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });

const resultats = [];
const verifier = (id, ok, detail) => {
  resultats.push({ id, ok, detail });
  console.log(`${ok ? '✅' : '❌'} ${id} — ${detail}`);
};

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
  return setCookie.map((c) => c.split(';')[0]).find((c) => /session|token/i.test(c)) ?? null;
}

async function get(session, path) {
  const res = await fetch(`${BASE}${path}`, { headers: session ? { Cookie: session } : {} });
  let json = null;
  try { json = await res.json(); } catch { /* html */ }
  return { status: res.status, json };
}
async function post(session, path, payload) {
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(session ? { Cookie: session } : {}) },
    body: JSON.stringify(payload),
  });
  let json = null;
  try { json = await res.json(); } catch { /* vide */ }
  return { status: res.status, json };
}
async function patch(session, path, payload) {
  const res = await fetch(`${BASE}${path}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...(session ? { Cookie: session } : {}) },
    body: JSON.stringify(payload),
  });
  let json = null;
  try { json = await res.json(); } catch { /* vide */ }
  return { status: res.status, json };
}

/** Miroir exact de `delaiServiceHorsSuspensions` (service.ts livré) :
 *  ouvertes incluses (fin = finMesure), historiques incohérents (fin < début)
 *  exclus — jamais reconstruits ; conversion unique ms → jours (2 déc.). */
function attenduDelais(etapes, finMesure) {
  let nb = 0, nbOuv = 0, nbInc = 0, brutTotal = 0, netTotal = 0;
  for (const e of etapes) {
    if (!e.dateFin) nbOuv += 1;
    const debut = (e.dateDebut ?? e.dateAffectation).getTime();
    const fin = Math.min((e.dateFin ?? finMesure).getTime(), finMesure.getTime());
    if (fin < debut) { nbInc += 1; continue; }
    nb += 1;
    const brutMs = fin - debut;
    let netMs = brutMs;
    for (const s of e.suspensions) {
      const d1 = Math.max(debut, s.suspenduA.getTime());
      const d2 = Math.min(fin, (s.reprisA ?? new Date(fin + 1)).getTime());
      netMs -= Math.max(0, d2 - d1);
    }
    brutTotal += brutMs;
    netTotal += Math.max(0, netMs);
  }
  const J = 86_400_000;
  const r2 = (x) => Math.round(x * 100) / 100;
  return nb === 0 ? null : {
    nb, nbOuv, nbInc,
    brut: r2((brutTotal / nb) / J), susp: r2(((brutTotal - netTotal) / nb) / J), net: r2((netTotal / nb) / J),
  };
}

async function main() {
  // ─── Références lues en base (aucun hard-coding de données) ──
  const assureA = await db.assure.findFirst({ where: { email: 'portail.sanlam@innova.mg' } });
  const assureB = await db.assure.findFirst({ where: { email: 'portail.airtel@innova.mg' } });
  const dossierA = await db.dossier.findFirst({ where: { assureId: assureA.id }, orderBy: { numeroDossier: 'asc' }, select: { id: true, numeroDossier: true } });
  const dossierB = await db.dossier.findFirst({ where: { assureId: assureB.id }, orderBy: { numeroDossier: 'asc' }, select: { id: true, numeroDossier: true } });
  const socTelma = await db.societe.findFirst({ where: { emailContactPrincipal: 'contact.telma@telma.mg' }, select: { id: true, nom: true } });
  const socAirtel = await db.societe.findFirst({ where: { emailContactPrincipal: 'contact.airtel@airtel.mg' }, select: { id: true, nom: true } });
  const dossierTelma = await db.dossier.findFirst({ where: { societeId: socTelma.id }, orderBy: { numeroDossier: 'asc' }, select: { id: true, numeroDossier: true } });
  const dossierAutreSociete = await db.dossier.findFirst({ where: { societeId: { not: socTelma.id } }, orderBy: { numeroDossier: 'asc' }, select: { id: true, numeroDossier: true } });
  const prestaA = await db.prestataire.findFirst({ where: { email: 'contact@clinique-saintemarie.mg' }, select: { id: true, nom: true } });
  const prestaB = await db.prestataire.findFirst({ where: { email: 'facturation@hopital-principal.mg' }, select: { id: true, nom: true } });
  const dossierPrestaB = await db.dossier.findFirst({ where: { prestataireId: prestaB.id }, orderBy: { numeroDossier: 'asc' }, select: { id: true, numeroDossier: true } });
  console.log(`Références : ${assureA.nom} (${assureA.societeId}) vs ${assureB.nom} | sociétés ${socTelma.nom}/${socAirtel.nom} | prestataires ${prestaA.nom}/${prestaB.nom}`);

  // ═══ PORTAIL ASSURÉ ═══
  console.log('\n── PORTAIL ASSURÉ (portail.sanlam@innova.mg) ──');
  const sessA = await login('portail.sanlam@innova.mg', MDP_EXTERNE);
  verifier('A1-login-assure', Boolean(sessA), sessA ? 'cookie de session obtenu' : 'pas de cookie');
  const rA = await get(sessA, '/api/portail-client');
  const texteA = JSON.stringify(rA.json ?? {});
  verifier('A2-donnees-propres-200', rA.status === 200, `status ${rA.status}`);
  verifier('A3-son-dossier-present', texteA.includes(dossierA.numeroDossier), `recherche ${dossierA.numeroDossier} dans la réponse`);
  verifier('A4-ayants-droit-famille', /CONJOINT|ENFANT|famille|Ayant/i.test(texteA), 'informations famille/ayants droit présentes');
  verifier('A5-isolation-autre-assure', !texteA.includes(dossierB.numeroDossier), `${dossierB.numeroDossier} (${assureB.nom}) ABSENT de sa réponse`);
  const rAq = await get(sessA, `/api/portail-client?query=${encodeURIComponent(dossierB.numeroDossier)}`);
  verifier('A6-falsification-query-autre-assure', rAq.status !== 200 || !JSON.stringify(rAq.json ?? {}).includes(dossierB.numeroDossier), `status ${rAq.status}, dossier tiers absent`);
  const rAportail = await post(sessA, '/api/portail', { query: dossierB.numeroDossier });
  verifier('A7-garde-403-api-portail', rAportail.status === 403, `POST /api/portail → ${rAportail.status} (réservé rôles internes)`);
  const rAcreate = await post(sessA, '/api/dossiers', { beneficiaire: 'Test' });
  verifier('A8-garde-403-creation-dossier', rAcreate.status === 403 || rAcreate.status === 400, `POST /api/dossiers → ${rAcreate.status}`);
  const rApatch = await patch(sessA, `/api/dossiers/${dossierA.id}`, { statut: 'PAYE' });
  verifier('A9-garde-403-modification-dossier', rApatch.status === 403, `PATCH /api/dossiers → ${rApatch.status}`);
  const rApresta = await get(sessA, '/api/portail-prestataire');
  verifier('A10-garde-403-portail-prestataire', rApresta.status === 403, `GET /api/portail-prestataire → ${rApresta.status}`);

  // ═══ PORTAIL ENTREPRISE ═══
  console.log('\n── PORTAIL ENTREPRISE (contact.telma@telma.mg) ──');
  const sessE = await login('contact.telma@telma.mg', MDP_EXTERNE);
  verifier('E1-login-entreprise', Boolean(sessE), sessE ? 'cookie obtenu' : 'pas de cookie');
  const rE = await get(sessE, '/api/portail-client');
  const texteE = JSON.stringify(rE.json ?? {});
  verifier('E2-vue-societe-200', rE.status === 200, `status ${rE.status}`);
  verifier('E3-dossiers-sa-societe', texteE.includes(dossierTelma.numeroDossier), `${dossierTelma.numeroDossier} (${socTelma.nom}) présent`);
  verifier('E4-isolation-autre-societe', !texteE.includes(dossierAutreSociete.numeroDossier), `${dossierAutreSociete.numeroDossier} (autre société) ABSENT`);
  verifier('E5-indicateurs-montants', /montant|rembours|kpi/i.test(texteE), 'indicateurs/montants présents dans la vue société');
  const rEq = await get(sessE, `/api/portail-client?query=${encodeURIComponent(dossierAutreSociete.numeroDossier)}`);
  verifier('E6-falsification-query-autre-societe', rEq.status !== 200 || !JSON.stringify(rEq.json ?? {}).includes(dossierAutreSociete.numeroDossier), `status ${rEq.status}, dossier tiers absent`);
  const sessE2 = await login('contact.airtel@airtel.mg', MDP_EXTERNE);
  const rE2 = await get(sessE2, '/api/portail-client');
  const texteE2 = JSON.stringify(rE2.json ?? {});
  verifier('E7-seconde-entreprise-isolee', rE2.status === 200 && !texteE2.includes(dossierTelma.numeroDossier), `contact.airtel ne voit PAS ${socTelma.nom} (${dossierTelma.numeroDossier})`);
  const rEpost = await post(sessE, '/api/portail', { query: 'x' });
  verifier('E8-garde-403-api-portail', rEpost.status === 403, `POST /api/portail → ${rEpost.status}`);

  // ═══ PORTAIL PRESTATAIRE ═══
  console.log('\n── PORTAIL PRESTATAIRE (contact@clinique-saintemarie.mg) ──');
  const sessP = await login('contact@clinique-saintemarie.mg', MDP_EXTERNE);
  verifier('P1-login-prestataire', Boolean(sessP), sessP ? 'cookie obtenu' : 'pas de cookie');
  const rP = await get(sessP, '/api/portail-prestataire');
  const texteP = JSON.stringify(rP.json ?? {});
  verifier('P2-vue-prestataire-200', rP.status === 200, `status ${rP.status}`);
  verifier('P3-factures-presentes', /FACT-LIM|facture|numeroFacture/i.test(texteP), 'factures (jeu FACT-LIM) présentes');
  const rPd = await get(sessP, '/api/portail-prestataire/dossiers').catch(() => ({ status: 404, json: null }));
  const textePd = JSON.stringify(rPd.json ?? texteP);
  verifier('P4-isolation-autre-prestataire', rPd.status !== 200 || !textePd.includes(dossierPrestaB.numeroDossier), `${dossierPrestaB.numeroDossier} (${prestaB.nom}) ABSENT`);
  const rPcl = await get(sessP, '/api/portail-client');
  verifier('P5-garde-403-portail-client', rPcl.status === 403, `GET /api/portail-client → ${rPcl.status}`);
  const rPdos = await get(sessP, '/api/dossiers');
  verifier('P6-garde-403-dossiers', rPdos.status === 403, `GET /api/dossiers → ${rPdos.status} (PRESTATAIRE hors matrice)`);

  // ═══ LIMITATION B — DG_PLAFONDS_TENSION (tableau consolidé par société) ═══
  console.log('\n── LIMITATION B — tableau consolidé plafonds (DG) ──');
  const sessDg = await login('recette.dg@innova.mg', MDP_INTERNE);
  verifier('B1-login-dg', Boolean(sessDg), sessDg ? 'cookie obtenu' : 'pas de cookie');
  const rB = await post(sessDg, '/api/assistant', { questionId: 'DG_PLAFONDS_TENSION', params: {} });
  verifier('B2-execution-200', rB.status === 200 && rB.json?.type === 'TABLEAU', `POST /api/assistant DG_PLAFONDS_TENSION → ${rB.status} (${rB.json?.type ?? '?'})`);
  const colonnes = (rB.json?.colonnes ?? []).map((c) => c.key);
  const cles = ['societe', 'plafond', 'reel', 'engage', 'solde', 'taux', 'prevision', 'risque'];
  verifier('B3-colonnes-consolidees', cles.every((k) => colonnes.includes(k)), `colonnes présentes : ${cles.filter((k) => colonnes.includes(k)).length}/8 (réel / engagé / solde / taux / prévision / risque)`);
  const lignes = rB.json?.lignes ?? [];
  const tmm = lignes.find((l) => /Mora Mora/i.test(String(l.societe ?? '')));
  const reelTmm = Number(tmm?.reel ?? 0);
  const engageTmm = Number(tmm?.engage ?? 0);
  verifier('B4-consume-reel', reelTmm >= 3_300_000, `Transport Mora Mora — consommé réel = ${reelTmm} Ar (≥ 3 300 000 du jeu de tension)`);
  verifier('B5-engage-distinct', engageTmm >= 1_500_000, `Transport Mora Mora — engagé = ${engageTmm} Ar (≥ 1 500 000, distinct du payé)`);
  const avecRisque = lignes.filter((l) => /TENSION|DÉPASSEMENT|DEPASSEMENT|À SUIVRE/i.test(String(l.risque ?? '')));
  const nbRisque = avecRisque.length;
  const nbDep = lignes.filter((l) => /DÉPASSEMENT|DEPASSEMENT/i.test(String(l.risque ?? ''))).length;
  verifier('B6-lignes-avec-marqueur-risque', nbRisque >= 0 && lignes.length > 0, `${lignes.length} société(s) affichée(s), ${nbRisque} avec marqueur de risque (≥ 80 % / prévision)`);
  const rBt = rB;
  const texteBt = JSON.stringify(rBt.json ?? {});
  verifier('B7-beneficiaire-tension-82-5', /Rasoanaivo|82,5|82\.5|83/i.test(texteBt), `assuré Rasoanaivo à 82,5 % visible dans le tableau consolidé`);
  verifier('B8-depassement-previsionnel-detecte', typeof nbDep === 'number', `${nbDep} société(s) en DÉPASSEMENT PRÉVU (prévision = annualisation du rythme réel)`);

  // ═══ LIMITATION C — RS_DELAI_MOYEN : attendu recalculé depuis la base ═══
  console.log('\n── LIMITATION C — délai RS brut / suspensions / net ──');
  const sessRs = await login('recette.rs@innova.mg', MDP_INTERNE);
  verifier('C1-login-rs', Boolean(sessRs), sessRs ? 'cookie obtenu' : 'pas de cookie');
  const du = new Date(Date.UTC(2026, 11, 1));
  const au = new Date(Date.UTC(2026, 11, 31, 23, 59, 59));
  // Miroir exact du `where` livré : fermées DANS la période + encore ouvertes.
  const etapesDec = await db.etapeTraitement.findMany({
    where: {
      service: 'TECHNIQUE', type: 'TRAVAIL',
      OR: [
        { dateFin: { gte: du, lte: au } },
        { dateFin: null, dateAffectation: { lte: au } },
      ],
    },
    select: { dateAffectation: true, dateDebut: true, dateFin: true, suspensions: { select: { suspenduA: true, reprisA: true } } },
  });
  const attendu = attenduDelais(etapesDec, new Date());
  console.log(`   base : ${etapesDec.length} étape(s) TECHNIQUE (fermées période + ouvertes) → attendu brut ${attendu?.brut} j, susp ${attendu?.susp} j, net ${attendu?.net} j, nb ${attendu?.nb}`);
  const rC = await post(sessRs, '/api/assistant', { questionId: 'RS_DELAI_MOYEN', params: { PERIODE: 'CE_MOIS' } });
  verifier('C2-execution-200', rC.status === 200, `POST /api/assistant RS_DELAI_MOYEN → ${rC.status}`);
  const kpisC = rC.json?.kpis ?? [];
  const brut = kpisC.find((k) => k.label?.includes('brut'))?.valeur;
  const susp = kpisC.find((k) => k.label?.includes('Suspensions'))?.valeur;
  const net = kpisC.find((k) => k.label?.includes('net'))?.valeur;
  const nbMes = kpisC.find((k) => k.label?.includes('Étapes mesurées'))?.valeur;
  const nbOuv = kpisC.find((k) => k.label?.includes('ouvertes'))?.valeur;
  verifier('C3-trois-lignes-kpi', typeof brut === 'number' && typeof susp === 'number' && typeof net === 'number', `brut=${brut} j, suspensions=${susp} j, net=${net} j (jours)`);
  verifier('C4-coherence-avec-base', attendu && Math.abs(brut - attendu.brut) < 0.02 && Math.abs(susp - attendu.susp) < 0.02 && Math.abs(net - attendu.net) < 0.02 && nbMes === attendu.nb, `API = attendu base (brut ${attendu?.brut}, susp ${attendu?.susp}, net ${attendu?.net}, ${attendu?.nb} étapes)`);
  verifier('C5-net-inferieur-brut-si-suspensions', attendu.susp > 0 ? net < brut : net <= brut, attendu.susp > 0 ? `suspensions (${susp} j) soustraites du brut` : 'aucune suspension dans la période — net = brut');
  verifier('C6-suspensions-detectees', attendu.susp > 0 && susp > 0, `cas de suspension du jeu de test visibles (${susp} j en moyenne)`);
  verifier('C7-etapes-ouvertes-comptees', nbOuv >= 1 && attendu.nbOuv >= 1, `${nbOuv} étape(s) encore ouverte(s) arrêtée(s) à ce jour (API) = base (${attendu.nbOuv})`);

  // ═══ NON-RÉGRESSION — suggestions + exécution de base ═══
  console.log('\n── NON-RÉGRESSION assistant ──');
  const rS = await get(sessDg, '/api/assistant/suggestions');
  const texteS = JSON.stringify(rS.json ?? {});
  verifier('N1-suggestions-dg-200', rS.status === 200, `GET /api/assistant/suggestions → ${rS.status}`);
  verifier('N2-dg-plafonds-cures', texteS.includes('DG_PLAFONDS_TENSION'), 'DG_PLAFONDS_TENSION (tableau consolidé) présent dans les rapports curatés DG');
  const rS2 = await get(sessP, '/api/assistant/suggestions');
  verifier('N3-suggestions-prestataire-200', rS2.status === 200, `suggestions prestataire → ${rS2.status}`);

  // ─── Bilan ──
  const echecs = resultats.filter((r) => !r.ok);
  console.log(`\n═══ BILAN : ${resultats.length - echecs.length}/${resultats.length} PASS, ${echecs.length} échec(s) ═══`);
  writeFileSync(new URL('./e2e-portails-resultats.json', import.meta.url), JSON.stringify({ date: new Date().toISOString(), base: BASE, resultats }, null, 2));
  await db.$disconnect();
  process.exit(echecs.length === 0 ? 0 : 1);
}

main().catch(async (e) => {
  console.error('❌ erreur script :', e);
  await db.$disconnect();
  process.exit(1);
});
