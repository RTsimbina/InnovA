/**
 * annuler-alignement.ts — Retour arrière de l'alignement des données (§8).
 * ────────────────────────────────────────────────────────────────────────────
 * Restaure les valeurs d'origine depuis un rapport de sauvegarde produit par
 * scripts/corriger-donnees.ts (backup-avant-correction-*.json, artefact du
 * workflow). Chaque restauration :
 *   - réécrit UNIQUEMENT les champs couverts par la sauvegarde ;
 *   - journalise dans AnomalieEvenement (COMMENTAIRE) et HistoriqueParametre
 *     l'annulation elle-même (append-only, jamais de réécriture d'historique) ;
 *   - ne touche pas aux statuts, décisions ni montants hors sauvegarde.
 *
 * Usage :
 *   DATABASE_URL="postgresql://…" npx tsx scripts/annuler-alignement.ts --backup=backups-alignement/backup-avant-correction-XXX.json
 */

import { db } from '../src/lib/db';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join, basename } from 'node:path';

const args = process.argv.slice(2);
const backupPath = args.find(a => a.startsWith('--backup='))?.split('=')[1];
const outDir = args.find(a => a.startsWith('--out='))?.split('=')[1] ?? 'rapport-alignement';

if (!backupPath) {
  console.error('Usage : --backup=<fichier backup-avant-correction-*.json>');
  process.exit(2);
}

const OPERATION_ID = `annulation-${Date.now().toString(36)}`;
const AUTEUR = 'Annulation de l\u2019alignement (script contrôlé)';

interface Sauvegarde {
  [dossierId: string]: {
    numeroDossier: string; statut: string;
    montantISA: string | null; referenceISA: string | null;
    montantCompta: string | null; referenceCompta: string | null;
    dateRapprochement: string | null;
    gestionnaireTechniqueId: string | null;
    historique: string;
  };
}

async function main() {
  const sauvegarde: Sauvegarde = JSON.parse(readFileSync(backupPath, 'utf8'));
  const ids = Object.keys(sauvegarde);
  console.log(`[annuler-alignement] ${ids.length} dossier(s) à restaurer depuis ${basename(backupPath)}`);
  mkdirSync(outDir, { recursive: true });
  const apres: string[] = [];

  for (const dossierId of ids) {
    const origine = sauvegarde[dossierId];
    await db.$transaction(async (tx) => {
      await tx.dossier.update({
        where: { id: dossierId },
        data: {
          montantISA: origine.montantISA === null ? null : origine.montantISA,
          referenceISA: origine.referenceISA,
          montantCompta: origine.montantCompta === null ? null : origine.montantCompta,
          referenceCompta: origine.referenceCompta,
          dateRapprochement: origine.dateRapprochement === null ? null : new Date(origine.dateRapprochement),
          gestionnaireTechniqueId: origine.gestionnaireTechniqueId,
          historique: origine.historique,
        },
      });
      const anomalies = await tx.anomalie.findMany({ where: { dossierId }, select: { id: true } });
      for (const a of anomalies) {
        await tx.anomalieEvenement.create({
          data: {
            anomalieId: a.id, action: 'COMMENTAIRE',
            detail: 'ANNULATION de l\u2019alignement du 16/12/2026 : valeurs d\u2019origine restaurées depuis la sauvegarde (retour arrière contrôlé).',
            utilisateurNom: AUTEUR, roleUtilisateur: 'SYSTEME',
          },
        });
      }
      await tx.historiqueParametre.create({
        data: {
          entite: 'Dossier', entiteId: dossierId, champ: 'RESTAURATION',
          ancienneValeur: null, nouvelleValeur: 'valeurs d\u2019origine restaurées (backup avant correction)',
          modifiePar: AUTEUR, action: 'MODIFICATION',
          niveau: 'SENSIBLE', module: 'Alignement des données',
          objet: `Dossier ${origine.numeroDossier}`,
          motif: 'Retour arrière de l\u2019alignement — sauvegarde préalable restaurée intégralement',
          operationId: OPERATION_ID,
        },
      });
      apres.push(dossierId);
    });
  }

  const fichier = join(outDir, `annulation-${OPERATION_ID}.json`);
  writeFileSync(fichier, JSON.stringify({ operationId: OPERATION_ID, backup: basename(backupPath), restaures: apres, date: new Date().toISOString() }, null, 2));
  console.log(`[annuler-alignement] restauration terminée : ${apres.length} dossier(s) — rapport ${fichier}`);
  await db.$disconnect();
}

main().catch((e) => { console.error('[annuler-alignement] ÉCHEC :', e); process.exit(1); });
