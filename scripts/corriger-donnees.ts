/**
 * corriger-donnees.ts — Corrections contrôlées à la source (mandat 16/12/2026).
 * ────────────────────────────────────────────────────────────────────────────
 * Règles impératives du mandat :
 *   - PREUVE OBLIGATOIRE : une correction n'est planifiée QUE si les données
 *     internes la prouvent — rapprochement CONFIRMÉ × CORRESPONDANCE (critère
 *     fiable numeroDossier) pour les montants ISA/Compta, auteur identifié
 *     dans l'historique append-only pour le gestionnaire technique ;
 *   - LISTE BLANCHE : seuls les champs corrigeables du type d'anomalie
 *     (anomalies-referentiels.ts) peuvent être posés — jamais un statut, des
 *     montants vérifiés, une décision ou une date de circuit ;
 *   - JAMAIS d'écrasement : un champ déjà renseigné n'est jamais modifié ;
 *   - JAMAIS de dossier clôturé (PAYE / REJETE) ;
 *   - RIEN n'est déduit ni fabriqué : sans preuve, la valeur reste inconnue et
 *     l'anomalie reste « à traiter » pour intervention humaine ;
 *   - TOUT est tracé : backup JSON du dossier (artefact), AnomalieEvenement
 *     (journal append-only), HistoriqueParametre (journal d'audit), entrée
 *     d'historique du dossier clairement identifiée comme alignement scripté ;
 *   - TOUT est réversible : scripts/annuler-alignement.ts restaure les valeurs
 *     d'origine depuis le rapport de sauvegarde.
 *
 * Modes :
 *   --mode=plan   : calcule le plan COMPLET sans écrire (artefact JSON) ;
 *   --mode=apply  : applique les corrections prouvées du plan + constats
 *                   journalisés (COMMENTAIRE) sur les non-corrigibles.
 *
 * Usage :
 *   DATABASE_URL="postgresql://…" npx tsx scripts/corriger-donnees.ts --mode=plan|apply --out=rapport-alignement
 */

import { db } from '../src/lib/db';
import { parserHistorique, serialiserHistorique, validerEntreeHistorique } from '../src/lib/historique-dossier';
import { type EtatAnomalie } from '../src/lib/anomalies-referentiels';
import {
  TYPES_CORRIGEABLES, DOSSIERS_VERROUILLES, AUTEUR,
  estPreuveValide, planifierRapprochement, planifierGestionnaire, normaliserNomComplet,
  type PlanCorrection,
} from './regles-correction';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const mode = args.find(a => a.startsWith('--mode='))?.split('=')[1] ?? 'plan';
const outDir = args.find(a => a.startsWith('--out='))?.split('=')[1] ?? 'rapport-alignement';

if (!['plan', 'apply'].includes(mode)) {
  console.error('Mode inconnu : plan | apply');
  process.exit(2);
}

const OPERATION_ID = `alignement-${new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14)}`;
const AUTEUR = 'Alignement des données (script contrôlé 16/12/2026)';
/** Dossiers clôturés : jamais de correction de champ (même règle que les
 * gardes de régularisation — un dossier PAYÉ ou REJETÉ est historisé clos). */
const DOSSIERS_VERROUILLES = new Set(['PAYE', 'REJETE']);
/** Types disposant d'un mécanisme de PREUVE interne (les autres sont signalés
 * pour intervention humaine — jamais corrigés automatiquement). */
const TYPES_CORRIGEABLES = new Set([
  'EN_PAIEMENT_SANS_RAPPROCHEMENT',
  'SOURCE_ISA_SANS_MONTANT',
  'SOURCE_SAGE_SANS_MONTANT',
  'GEST_TECHNIQUE_NON_IDENTIFIE',
]);

// ─── Exécution ───────────────────────────────────────────────────────────────

interface ConstatNonCorrigible { anomalieId: string; dossierId: string; numeroDossier: string; type: string; raison: string }

async function main() {
  console.log(`[corriger-donnees] mode=${mode} opération=${OPERATION_ID}`);
  mkdirSync(outDir, { recursive: true });

  // 1. Les anomalies à examiner : types corrigeables, état non clôturé.
  const anomalies = await db.anomalie.findMany({
    where: { type: { in: [...TYPES_CORRIGEABLES] }, etat: { notIn: ['REGULARISE', 'NON_REGULARISABLE'] } },
    select: { id: true, dossierId: true, type: true, etat: true, correction: true },
  });
  const ids = [...new Set(anomalies.map(a => a.dossierId))];
  const dossiers = await db.dossier.findMany({
    where: { id: { in: ids } },
    include: { rapprochements: true },
  });
  const dossierParId = new Map(dossiers.map(d => [d.id, d]));

  // Utilisateurs actifs du service Technique (preuve par nom exact unique).
  const utilisateursTechnique = await db.utilisateur.findMany({
    where: { role: 'TECHNIQUE', actif: true },
    select: { id: true, nom: true, prenom: true, role: true, actif: true },
  });

  const planApplique: unknown[] = [];
  const planRefuse: ConstatNonCorrigible[] = [];
  const constatsHumain: ConstatNonCorrigible[] = [];
  const backupDossiers: Record<string, unknown> = {};

  for (const anomalie of anomalies) {
    const dossier = dossierParId.get(anomalie.dossierId);
    if (!dossier) {
      planRefuse.push({ anomalieId: anomalie.id, dossierId: anomalie.dossierId, numeroDossier: '?', type: anomalie.type, raison: 'Dossier introuvable' });
      continue;
    }
    let plan: PlanCorrection;
    if (anomalie.type === 'GEST_TECHNIQUE_NON_IDENTIFIE') {
      const entrees = parserHistorique(dossier.historique).map(e => validerEntreeHistorique(e));
      // L'entrée la plus récente de l'intervention technique qui porte son auteur.
      const avecAuteur = [...entrees].reverse().find(e =>
        ['EN_ANALYSE', 'VALIDE'].includes(e.statut) && (e.userId || e.auteur));
      let utilisateur = null;
      if (avecAuteur?.userId) {
        utilisateur = utilisateursTechnique.find(u => u.id === avecAuteur.userId) ?? null;
      } else if (avecAuteur?.auteur) {
        const cible = normaliserNomComplet(avecAuteur.auteur, null);
        const matches = utilisateursTechnique.filter(u => normaliserNomComplet(u.nom, u.prenom) === cible);
        utilisateur = matches.length === 1 ? matches[0] : null;
      }
      plan = planifierGestionnaire(
        dossier.statut,
        dossier.gestionnaireTechniqueId,
        { auteurId: avecAuteur?.userId ?? null, auteurNom: avecAuteur?.auteur ?? null, date: avecAuteur?.date ?? new Date().toISOString() },
        utilisateur,
      );
    } else {
      // Preuve comptable : rapprochement(s) confirmé(s) × correspondance du dossier.
      const confirmes = (dossier.rapprochements ?? [])
        .filter(l => estPreuveValide({ id: l.id, correspondance: l.correspondance, statutRapprochement: l.statutRapprochement, montantISA: l.montantISA ? String(l.montantISA) : null, montantCompta: l.montantCompta ? String(l.montantCompta) : null, referenceISA: l.referenceISA, referenceCompta: l.referenceCompta, date: l.date.toISOString() }));
      if (confirmes.length > 1) {
        // Ambiguïté : plusieurs confirmations — valeur incertaine, intervention humaine.
        plan = { ok: false, raison: `${confirmes.length} rapprochements confirmés : valeurs ambiguës, décision humaine requise` };
      } else if (confirmes.length === 0) {
        plan = { ok: false, raison: 'Aucun rapprochement CONFIRMÉ × CORRESPONDANCE en base : aucun montant ne peut être déduit sans preuve' };
      } else {
        const l = confirmes[0];
        plan = planifierRapprochement(anomalie.type, dossier.statut, {
          montantISA: dossier.montantISA ? String(dossier.montantISA) : null,
          referenceISA: dossier.referenceISA,
          montantCompta: dossier.montantCompta ? String(dossier.montantCompta) : null,
          referenceCompta: dossier.referenceCompta,
          dateRapprochement: dossier.dateRapprochement ? dossier.dateRapprochement.toISOString() : null,
        }, { id: l.id, correspondance: l.correspondance, statutRapprochement: l.statutRapprochement, montantISA: l.montantISA ? String(l.montantISA) : null, montantCompta: l.montantCompta ? String(l.montantCompta) : null, referenceISA: l.referenceISA, referenceCompta: l.referenceCompta, date: l.date.toISOString() });
      }
    }
    // Idempotence : une correction déjà posée ne se re-pose pas.
    if (plan.ok && anomalie.correction) {
      plan = { ok: false, raison: 'Correction déjà posée sur cette anomalie (idempotent)' };
    }

    if (!plan.ok) {
      const entree = { anomalieId: anomalie.id, dossierId: anomalie.dossierId, numeroDossier: dossier.numeroDossier, type: anomalie.type, raison: plan.raison ?? 'Sans preuve' };
      // Types sans mécanisme de preuve → intervention humaine listée telle quelle.
      if (!TYPES_CORRIGEABLES.has(anomalie.type)) constatsHumain.push(entree);
      else planRefuse.push(entree);
      continue;
    }

    // ─── Corrections prouvées ────────────────────────────────────────────────
    if (mode === 'plan') {
      planApplique.push({ anomalieId: anomalie.id, dossierId: dossier.id, numeroDossier: dossier.numeroDossier, type: anomalie.type, champs: plan.champs, preuveId: plan.preuveId, preuve: plan.preuve, applique: false });
      continue;
    }
    // Backup du dossier avant écriture (réversibilité §8).
    backupDossiers[dossier.id] = {
      numeroDossier: dossier.numeroDossier, statut: dossier.statut,
      montantISA: dossier.montantISA ? String(dossier.montantISA) : null,
      referenceISA: dossier.referenceISA,
      montantCompta: dossier.montantCompta ? String(dossier.montantCompta) : null,
      referenceCompta: dossier.referenceCompta,
      dateRapprochement: dossier.dateRapprochement,
      gestionnaireTechniqueId: dossier.gestionnaireTechniqueId,
      historique: dossier.historique,
    };
    const etatAvant = anomalie.etat as EtatAnomalie;
    const etatApres: EtatAnomalie = 'A_VALIDER'; // la VALIDATION reste humaine
    const dataDossier: Record<string, string | Date> = {};
    for (const c of plan.champs!) {
      dataDossier[c.champ] = c.champ === 'dateRapprochement' ? new Date(c.nouveau) : c.nouveau;
    }
    const commentaireHisto = `Alignement des données du 16/12/2026 : ${plan.champs!.map(c => c.champ).join(', ')} complété(s) depuis une preuve interne (${plan.preuve}). Valeurs d'origine conservées dans le journal d'audit. Statut inchangé.`;

    await db.$transaction(async (tx) => {
      await tx.dossier.update({ where: { id: dossier.id }, data: dataDossier });
      await tx.anomalie.update({
        where: { id: anomalie.id },
        data: { etat: etatApres, correction: plan.preuve },
      });
      await tx.anomalieEvenement.create({
        data: {
          anomalieId: anomalie.id, action: 'CORRECTION',
          ancienEtat: etatAvant, nouvelEtat: etatApres,
          detail: `Correction POSÉE PAR SCRIPT CONTRÔLÉ, soumise à validation humaine — preuve : ${plan.preuve}`,
          utilisateurId: null, utilisateurNom: AUTEUR, roleUtilisateur: 'SYSTEME',
        },
      });
      // Historique du dossier : ajout append-only, statut inchangé, auteur explicite.
      const entrees = parserHistorique(dossier.historique).map(e => validerEntreeHistorique(e));
      entrees.push(validerEntreeHistorique({
        date: new Date().toISOString(),
        statut: dossier.statut,
        commentaire: commentaireHisto,
        auteur: AUTEUR,
        auteurRole: 'SYSTEME',
      }));
      await tx.dossier.update({ where: { id: dossier.id }, data: { historique: serialiserHistorique(entrees) } });
      for (const c of plan.champs!) {
        await tx.historiqueParametre.create({
          data: {
            entite: 'Dossier', entiteId: dossier.id,
            champ: c.champ, ancienneValeur: c.ancien, nouvelleValeur: c.nouveau,
            modifiePar: AUTEUR, action: 'MODIFICATION',
            niveau: 'SENSIBLE', module: 'Alignement des données',
            objet: `Dossier ${dossier.numeroDossier}`,
            motif: `Correction à la source — preuve : ${plan.preuve}`,
            operationId: OPERATION_ID,
          },
        });
      }
    });
    planApplique.push({ anomalieId: anomalie.id, dossierId: dossier.id, numeroDossier: dossier.numeroDossier, type: anomalie.type, champs: plan.champs, preuveId: plan.preuveId, preuve: plan.preuve, applique: true });
  }

  // ─── Constat journalisé sur les non-corrigibles (une seule fois) ───────────
  if (mode === 'apply' && constatsHumain.length) {
    for (const c of constatsHumain) {
      const deja = await db.anomalieEvenement.count({
        where: { anomalieId: c.anomalieId, action: 'COMMENTAIRE', utilisateurNom: AUTEUR },
      });
      if (deja === 0) {
        await db.anomalieEvenement.create({
          data: {
            anomalieId: c.anomalieId, action: 'COMMENTAIRE',
            detail: `Intervention HUMAINE requise (alignement du 16/12/2026) : ${c.raison}. Aucune valeur n'a été posée automatiquement — la donnée reste non vérifiée.`,
            utilisateurNom: AUTEUR, roleUtilisateur: 'SYSTEME',
          },
        });
      }
    }
  }

  // ─── Rapports (artefacts) ──────────────────────────────────────────────────
  const horodatage = new Date().toISOString();
  if (mode === 'apply' && Object.keys(backupDossiers).length) {
    writeFileSync(join(outDir, `backup-avant-correction-${OPERATION_ID}.json`), JSON.stringify(backupDossiers, null, 2));
  }
  const rapport = {
    genereLe: horodatage, operationId: OPERATION_ID, mode,
    correctionsProuvees: planApplique,
    correctionsRefusees: planRefuse,
    interventionsHumaines: constatsHumain,
    resume: {
      corrigeables: planApplique.filter(p => p.applique !== false).length,
      enAttenteValidation: mode === 'apply' ? planApplique.filter(p => p.applique === true).length : 0,
      refusesAvecRaison: planRefuse.length,
      interventionsHumaines: constatsHumain.length,
    },
  };
  writeFileSync(join(outDir, `correction-${mode}-${horodatage.replace(/[:.]/g, '-')}.json`), JSON.stringify(rapport, null, 2));
  console.log(`[corriger-donnees] corrections prouvées : ${rapport.resume.corrigeable}`);
  console.log(`[corriger-donnees] refusées (raison journalisée) : ${planRefuse.length}`);
  console.log(`[corriger-donnees] interventions humaines : ${constatsHumain.length}`);
  console.log(`[corriger-donnees] rapport : ${join(outDir, `correction-${mode}-${horodatage.replace(/[:.]/g, '-')}.json`)}`);
  await db.$disconnect();
}

main().catch((e) => { console.error('[corriger-donnees] ÉCHEC :', e); process.exit(1); });
