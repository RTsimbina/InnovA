/**
 * verif-coherence-recette.mjs — Preuve de cohérence DB ↔ PDF (audit réserves
 * 2026-12-18). Compare, pour la même société et la même période (Shopee
 * Madagascar, Mars 2026, bornes Antananarivo UTC+3), les agrégats calculés
 * en SQL sur la base de recette avec les valeurs lues dans le PDF généré par
 * l'API /api/reporting/rapport (rapport-mars-shopee.pdf).
 *
 *   node scripts/verif-coherence-recette.mjs "<DATABASE_URL>" "<chemin PDF>"
 *
 * Affiche PASS/FAIL par vérification et un code de sortie global.
 */
import { Client } from 'pg';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const [url, cheminPdf] = process.argv.slice(2);
if (!url || !cheminPdf) {
  console.error('Usage: node scripts/verif-coherence-recette.mjs <DATABASE_URL> <pdf>');
  process.exit(2);
}

// ─── Valeurs attendues : extraites du PDF (source : pdftotext) ───────────────
// pdftotext sort une valeur par ligne : on prend la 1re ligne non vide après
// l'ancre ; pour les tables (fonds disponibles), on s'appuie sur l'ordre des
// colonnes de la ligne de données qui suit l'en-tête de section.
const textePdf = execFileSync('pdftotext', [cheminPdf, '-'], { encoding: 'utf8' });
const lignes = textePdf.split('\n').map((l) => l.trim());
function ligneNumeriqueApres(ancre) {
  const i = lignes.findIndex((l) => l === ancre || l.startsWith(ancre));
  if (i < 0) throw new Error(`Libellé absent du PDF : ${ancre}`);
  // Première ligne non vide contenant un chiffre (les en-têtes de colonnes
  // voisins — Taux, Société… — sont sautés ; pdftotext linéarise colonne par
  // colonne, la valeur suit toujours son en-tête dans le même bloc).
  return lignes.slice(i + 1).find((l) => /[0-9]/.test(l) && l.length > 0);
}
const nombre = (s) => {
  const chiffres = String(s).replace(/[^0-9.,]/g, '').replace(',', '.');
  return Number(chiffres);
};

// Table « Fonds Disponibles par Contrat » : ligne de données = la ligne
// « Shopee Madagascar » qui suit le titre de section (colonnes : société,
// référence, budget, utilisé, solde, taux).
function ligneDonneesFonds() {
  const iSection = lignes.findIndex((l) => l === 'Fonds Disponibles par Contrat');
  const iLigne = lignes.findIndex((l, i) => i > iSection && l === 'Shopee Madagascar');
  return lignes.slice(iLigne, iLigne + 6);
}
const ligneFonds = ligneDonneesFonds();

// ─── Bornes Antananarivo (UTC+3) de Mars 2026 — même convention que periodes.ts ─
const DEBUT = '2026-02-28T21:00:00Z'; // 01/03 00:00 Antananarivo
const FIN = '2026-03-31T21:00:00Z';   // 01/04 00:00 Antananarivo

const c = new Client({ connectionString: url });
await c.connect();

const so = await c.query(`
  SELECT id FROM "Societe" WHERE nom = 'Shopee Madagascar'`);
const societeId = so.rows[0].id;

// 1. Statuts des dossiers reçus dans la période (définition kpi/route : count
//    par statut ACTUEL parmi les dossiers reçus dans la période).
const statuts = await c.query(`
  SELECT statut, COUNT(*)::int AS n, 0 AS ordre FROM "Dossier"
  WHERE "societeId" = $1 AND "dateReception" >= $2 AND "dateReception" < $3
  GROUP BY statut`, [societeId, DEBUT, FIN]);
const nStatut = Object.fromEntries(statuts.rows.map((r) => [r.statut, r.n]));
const recusAtt = nStatut.RECU ?? 0;
const payesAtt = nStatut.PAYE ?? 0;
const rejetesAtt = nStatut.REJETE ?? 0;
const traitesAtt = (nStatut.VALIDE ?? 0) + payesAtt;

// 2. Montants de la période.
const montants = await c.query(`
  SELECT COALESCE(SUM("montantReclame"),0) AS reclame, COALESCE(SUM("montantPaye"),0) AS paye
  FROM "Dossier"
  WHERE "societeId" = $1 AND "dateReception" >= $2 AND "dateReception" < $3`,
  [societeId, DEBUT, FIN]);

// 3. Délai moyen de paiement (dossiers PAYE reçus dans la période).
const delai = await c.query(`
  SELECT AVG(EXTRACT(EPOCH FROM ("datePaiement" - "dateReception"))/86400.0) AS jours
  FROM "Dossier"
  WHERE "societeId" = $1 AND "dateReception" >= $2 AND "dateReception" < $3
    AND statut = 'PAYE' AND "datePaiement" IS NOT NULL`,
  [societeId, DEBUT, FIN]);

// 4. Appels de fonds de la période.
const appels = await c.query(`
  SELECT COUNT(*)::int AS n FROM "AppelDeFonds" a
  JOIN "Contrat" ct ON ct.id = a."contratId"
  WHERE ct."societeId" = $1 AND a."dateAppel" >= $2 AND a."dateAppel" < $3`,
  [societeId, DEBUT, FIN]);

// 5. Budget du contrat (règle unique : les ANNULE ne consomment pas).
const budget = await c.query(`
  SELECT ct.reference, ct."budgetAnnuel" AS annuel,
         COALESCE(SUM(CASE WHEN a.statut <> 'ANNULE' THEN a.montant ELSE 0 END),0) AS utilise
  FROM "Contrat" ct LEFT JOIN "AppelDeFonds" a ON a."contratId" = ct.id
  WHERE ct."societeId" = $1 GROUP BY ct.id, ct.reference, ct."budgetAnnuel"`,
  [societeId]);
const b = budget.rows.find((r) => r.reference === 'CTR-SHOP-2026');

// 6. Volume mensuel mars (société filtrée).
const volume = await c.query(`
  SELECT COUNT(*)::int AS n FROM "Dossier"
  WHERE "societeId" = $1 AND "dateReception" >= $2 AND "dateReception" < $3`,
  [societeId, DEBUT, FIN]);

await c.end();

// ─── Comparaison avec le PDF ─────────────────────────────────────────────────
let echecs = 0;
function verif(label, attendu, lu) {
  const ok = Math.abs(Number(attendu) - Number(lu)) < 0.02;
  if (!ok) echecs++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}  db=${attendu}  pdf=${lu}`);
}

const periodePdf = textePdf.includes('Période : Mars 2026 — Shopee Madagascar');
console.log(`${periodePdf ? 'PASS' : 'FAIL'}  en-tête période/société  « Mars 2026 — Shopee Madagascar »`);
if (!periodePdf) echecs++;

verif('Total reçus (statut RECU)', recusAtt, nombre(ligneNumeriqueApres('Total reçus')));
verif('Total traités (VALIDE+PAYE)', traitesAtt, nombre(ligneNumeriqueApres('Total traités')));
verif('Total payés (PAYE)', payesAtt, nombre(ligneNumeriqueApres('Total payés')));
verif('Total rejetés', rejetesAtt, nombre(ligneNumeriqueApres('Total rejetés')));
verif('Montant réclamé', montants.rows[0].reclame, nombre(ligneNumeriqueApres('Montant réclamé')));
verif('Montant payé', montants.rows[0].paye, nombre(ligneNumeriqueApres('Montant payé')));
verif('Délai moyen (jours)', Number(delai.rows[0].jours).toFixed(2), nombre(ligneNumeriqueApres('Délai moyen')).toFixed(2));
verif('Appels de fonds du mois', appels.rows[0].n, nombre(ligneNumeriqueApres('Appels du mois')));
// Table « Fonds Disponibles par Contrat » : pdftotext linéarise le tableau
// colonne par colonne — chaque valeur suit directement son en-tête de colonne
// (Budget annuel / Utilisé / Solde disponible).
verif('Budget annuel CTR-SHOP-2026', b.annuel, nombre(ligneNumeriqueApres('Budget annuel')));
verif('Budget utilisé (ANNULE exclus)', b.utilise, nombre(ligneNumeriqueApres('Utilisé')));
verif('Solde disponible', Number(b.annuel) - Number(b.utilise), nombre(ligneNumeriqueApres('Solde disponible')));
verif('Volume mensuel 2026-03', volume.rows[0].n, nombre(ligneNumeriqueApres('2026-03')));

console.log(echecs === 0 ? '\nCOHÉRENCE TOTALE DB ↔ PDF (12 vérifications)' : `\n${echecs} ÉCART(S) DÉTECTÉ(S)`);
process.exit(echecs === 0 ? 0 : 1);
