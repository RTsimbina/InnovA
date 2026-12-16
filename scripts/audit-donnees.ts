/**
 * audit-donnees.ts — Audit et alignement des données InnovA (mandat 16/12/2026).
 * ────────────────────────────────────────────────────────────────────────────
 * Mode audit (défaut, LECTURE SEULE) :
 *   - exécute la détection SQL officielle (src/lib/anomalies-detect-sql.ts,
 *     source unique des 10 contrôles) sur la base cible ;
 *   - ajoute les contrôles d'intégrité relationnelle (doublons, références,
 *     cohérence bénéficiaire↔assuré lié, montants) ;
 *   - photographie l'état de la table Anomalie ;
 *   - écrit un rapport JSON + un CSV par type pour l'intervention humaine.
 * Mode rescan : alimente la table Anomalie (idempotent — ON CONFLICT DO
 * NOTHING, aucune ligne déjà travaillée n'est réinitialisée) + événement
 * DETECTION par nouvelle ligne (journal append-only conservé).
 *
 * Usage :
 *   DATABASE_URL="postgresql://…" npx tsx scripts/audit-donnees.ts --mode=audit --out=reports
 *
 * Règles du mandat : aucune donnée n'est modifiée en mode audit ; rien n'est
 * « réparé » ici — la correction est un acte contrôlé tracé
 * (scripts/corriger-donnees.ts), jamais automatique.
 */

import { Prisma } from '@prisma/client';
import { db } from '../src/lib/db';
import { SQL_DETECTION_ANOMALIES } from '../src/lib/anomalies-detect-sql';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const mode = args.find(a => a.startsWith('--mode='))?.split('=')[1] ?? 'audit';
const outDir = args.find(a => a.startsWith('--out='))?.split('=')[1] ?? 'reports';

if (!['audit', 'rescan'].includes(mode)) {
  console.error(`Mode inconnu : ${mode} (audit | rescan)`);
  process.exit(2);
}

const OPERATION_ID = `audit-donnees-${new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14)}`;

async function main() {
  const horodatage = new Date().toISOString();
  console.log(`[audit-donnees] mode=${mode} opération=${OPERATION_ID}`);

  // ─── 1. Détection officielle (lecture) ─────────────────────────────────────
  const detectes = await db.$queryRawUnsafe<{
    dossierId: string; type: string; serviceResponsable: string; priorite: string; detail: string;
  }>(SQL_DETECTION_ANOMALIES);
  console.log(`[audit-donnees] détection : ${detectes.length} constat(s)`);

  // ─── 2. Contrôles d'intégrité relationnelle additionnels (§5 du mandat) ────
  const doublonsNumeroDossier = await db.$queryRawUnsafe<{ numero: string; total: bigint; exemples: string }>(`
    SELECT "numeroDossier" AS numero, COUNT(*) AS total, string_agg("id", ',') AS exemples
    FROM "Dossier" GROUP BY "numeroDossier" HAVING COUNT(*) > 1`);
  const doublonsNumeroDemande = await db.$queryRawUnsafe<{ numero: string; total: bigint; exemples: string }>(`
    SELECT "numeroDemande" AS numero, COUNT(*) AS total, string_agg("id", ',') AS exemples
    FROM "Dossier"
    WHERE "categorieDossier" = 'REMBOURSEMENT_ASSURE' AND "numeroDemande" IS NOT NULL
    GROUP BY "numeroDemande" HAVING COUNT(*) > 1`);
  // Bénéficiaire du dossier ≠ nom de l'assuré LIÉ (relation directe, autre
  // contrôle que BENEF_ABSENT_REFERENTIEL qui teste tout le référentiel).
  const benefVsAssureLie = await db.$queryRawUnsafe<{ dossierId: string; beneficiaire: string; assureLie: string }>(`
    SELECT d."id" AS "dossierId", d."beneficiaire", (a."nom" || coalesce(' ' || a."prenom", '')) AS "assureLie"
    FROM "Dossier" d JOIN "Assure" a ON a."id" = d."assureId"
    WHERE lower(translate(regexp_replace(trim(a."nom" || ' ' || coalesce(a."prenom", '')), '\\s+', ' ', 'g'),
                          'àâäãéèêëîïíôöõùûüçñ', 'aaaeeeeiiiioooouuucn'))
          <> lower(translate(regexp_replace(trim(d."beneficiaire"), '\\s+', ' ', 'g'),
                             'àâäãéèêëîïíôöõùûüçñ', 'aaaeeeeiiiioooouuucn'))`);
  const payeSuperieurValide = await db.$queryRawUnsafe<{ dossierId: string; paye: string; valide: string }>(`
    SELECT "id" AS "dossierId", "montantPaye"::text AS paye, "montantValide"::text AS valide
    FROM "Dossier"
    WHERE "montantPaye" IS NOT NULL AND "montantValide" IS NOT NULL AND "montantPaye" > "montantValide"`);
  const montantsNegatifs = await db.$queryRawUnsafe<{ dossierId: string; champ: string; valeur: string }>(`
    SELECT "id" AS "dossierId", 'montantReclame' AS champ, "montantReclame"::text AS valeur
    FROM "Dossier" WHERE "montantReclame" < 0
    UNION ALL
    SELECT "id", 'montantValide', "montantValide"::text FROM "Dossier" WHERE "montantValide" < 0
    UNION ALL
    SELECT "id", 'montantPaye', "montantPaye"::text FROM "Dossier" WHERE "montantPaye" < 0`);
  // Rapprochements confirmés en double (une seule ligne confirmée doit exister)
  const rapprochementsConfirmesDoubles = await db.$queryRawUnsafe<{ dossierId: string; total: bigint; exemples: string }>(`
    SELECT "dossierId", COUNT(*) AS total, string_agg("id", ',') AS exemples
    FROM "RapprochementLigne" WHERE "statutRapprochement" = 'CONFIRME'
    GROUP BY "dossierId" HAVING COUNT(*) > 1`);
  // Justificatifs référencés sans fichier physique exploitable (nom vide)
  const justificatifsSansFichier = await db.$queryRawUnsafe<{ dossierId: string; count: bigint }>(`
    SELECT "dossierId", COUNT(*) AS count FROM "Justificatif"
    WHERE "chemin" = '' OR "nomFichier" = ''
    GROUP BY "dossierId"`);

  // ─── 3. État actuel de la table Anomalie (traçabilité conservée) ───────────
  const parTypeEtat = await db.anomalie.groupBy({ by: ['type', 'etat'], _count: true });
  const totalAnomalies = await db.anomalie.count();

  // ─── 4. Détail par dossier (champs d'analyse pour l'intervention humaine) ──
  const idsConcerne = [...new Set(detectes.map(d => d.dossierId))];
  const dossiers = idsConcerne.length
    ? await db.dossier.findMany({
        where: { id: { in: idsConcerne } },
        select: {
          id: true, numeroDossier: true, statut: true, source: true,
          beneficiaire: true, assureId: true, numeroDemande: true,
          nombrePiecesDeclare: true, categorieDossier: true,
          montantReclame: true, montantValide: true, montantPaye: true,
          montantISA: true, referenceISA: true, montantCompta: true, referenceCompta: true,
          dateRapprochement: true, gestionnaireTechniqueId: true, societeId: true,
        },
      })
    : [];
  const parId = new Map(dossiers.map(d => [d.id, d]));

  const parType: Record<string, unknown[]> = {};
  for (const d of detectes) {
    (parType[d.type] ??= []).push({
      dossierId: d.dossierId,
      ...(parId.get(d.dossierId) ?? {}),
    });
  }
  const compteurs: Record<string, number> = {};
  for (const [t, liste] of Object.entries(parType)) compteurs[t] = liste.length;

  // ─── 5. Rapport ────────────────────────────────────────────────────────────
  const rapport = {
    genereLe: horodatage,
    operationId: OPERATION_ID,
    mode,
    base: { moteur: 'PostgreSQL (cible DATABASE_URL — identifiants masqués)' },
    totalDossiersConcerne: idsConcerne.length,
    totalConstats: detectes.length,
    compteursParType: compteurs,
    detection: parType,
    integrity: {
      doublonsNumeroDossier: doublonsNumeroDossier.map(r => ({ ...r, total: Number(r.total) })),
      doublonsNumeroDemande: doublonsNumeroDemande.map(r => ({ ...r, total: Number(r.total) })),
      beneficiaireDiffereDeAssureLie: benefVsAssureLie.length,
      benefVsAssureLie: benefVsAssureLie.slice(0, 200),
      payeSuperieurValide: payeSuperieurValide.map(r => ({ ...r })),
      montantsNegatifs: montantsNegatifs.map(r => ({ ...r })),
      rapprochementsConfirmesDoubles: rapprochementsConfirmesDoubles.map(r => ({ ...r, total: Number(r.total) })),
      justificatifsSansFichier: justificatifsSansFichier.map(r => ({ ...r, count: Number(r.count) })),
    },
    anomalieTable: { total: totalAnomalies, parTypeEtat: parTypeEtat.map(r => ({ type: r.type, etat: r.etat, total: r._count })) },
  };

  mkdirSync(outDir, { recursive: true });
  const fichierRapport = join(outDir, `audit-donnees-${horodatage.replace(/[:.]/g, '-')}.json`);
  writeFileSync(fichierRapport, JSON.stringify(rapport, null, 2));

  // CSV par type (intervention humaine)
  const fichiersCsv: string[] = [];
  for (const [type, liste] of Object.entries(parType)) {
    const entetes = Object.keys(liste[0] ?? { dossierId: '' });
    const csv = [
      entetes.join(','),
      ...liste.map((l: Record<string, unknown>) => entetes.map(k => JSON.stringify(l[k] ?? '')).join(',')),
    ].join('\n');
    const f = join(outDir, `${type}-${horodatage.replace(/[:.]/g, '-')}.csv`);
    writeFileSync(f, csv);
    fichiersCsv.push(f);
  }

  console.log(`[audit-donnees] rapport : ${fichierRapport}`);
  for (const f of fichiersCsv) console.log(`[audit-donnees] csv : ${f}`);
  console.log(`[audit-donnees] compteurs : ${JSON.stringify(compteurs)}`);
  console.log(`[audit-donnees] intégrité : doublonsDossier=${doublonsNumeroDossier.length} doublonsRD=${doublonsNumeroDemande.length} benef≠assuréLie=${benefVsAssureLie.length} payé>validé=${payeSuperieurValide.length} montantsNégatifs=${montantsNegatifs.length} rapprochementsDoubles=${rapprochementsConfirmesDoubles.length}`);

  // ─── 6. Mode rescan : alimenter la table Anomalie (idempotent) ─────────────
  if (mode === 'rescan') {
    const existants = new Set(
      (await db.anomalie.findMany({ where: { dossierId: { in: idsConcerne } }, select: { dossierId: true, type: true } }))
        .map(a => `${a.dossierId}:${a.type}`),
    );
    const aCreer = detectes.filter(d => !existants.has(`${d.dossierId}:${d.type}`));
    if (aCreer.length) {
      await db.anomalie.createMany({
        data: aCreer.map(d => ({
          dossierId: d.dossierId, type: d.type,
          serviceResponsable: d.serviceResponsable, priorite: d.priorite, detail: d.detail,
        })),
        skipDuplicates: true,
      });
      const creees = await db.anomalie.findMany({
        where: { OR: aCreer.map(d => ({ dossierId: d.dossierId, type: d.type })) },
        select: { id: true },
      });
      await db.anomalieEvenement.createMany({
        data: creees.map(a => ({
          anomalieId: a.id, action: 'DETECTION', nouvelEtat: 'A_TRAITER',
          detail: 'Détection automatique (alignement des données du 16/12/2026 — contrôles de cohérence officiels).',
          utilisateurId: null, utilisateurNom: 'Contrôles automatiques de la plateforme', roleUtilisateur: 'SYSTEME',
        })),
      });
      console.log(`[audit-donnees] rescan : ${aCreer.length} anomalie(s) nouvelle(s) journalisée(s)`);
    } else {
      console.log('[audit-donnees] rescan : aucune nouvelle anomalie (détection idempotente)');
    }
  }

  await db.$disconnect();
}

main().catch((e) => { console.error('[audit-donnees] ÉCHEC :', e); process.exit(1); });
