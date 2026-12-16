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
import { TYPE_PAR_CODE, type EtatAnomalie } from '../src/lib/anomalies-referentiels';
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

// ─── Planification (fonctions PURES — testées par corriger-donnees.test.ts) ──

export interface LignePreuve {
  id: string;
  correspondance: string;
  statutRapprochement: string;
  montantISA: string | null;   // Decimal sérialisé
  montantCompta: string | null;
  referenceISA: string | null;
  referenceCompta: string | null;
  date: string;
}

export interface ChampCorrection { champ: string; ancien: string | null; nouveau: string }

export interface PlanCorrection {
  ok: boolean;
  raison?: string;
  champs?: ChampCorrection[];
  preuveId?: string;
  preuve?: string;
}

/** Preuve comptable : un rapprochement n'est fiable que CONFIRMÉ × CORRESPONDANCE. */
export function estPreuveValide(ligne: LignePreuve): boolean {
  if (ligne.statutRapprochement !== 'CONFIRME') return false;
  if (ligne.correspondance !== 'CORRESPONDANCE') return false;
  return ligne.montantISA !== null || ligne.montantCompta !== null;
}

/**
 * Planifie la correction comptable d'une anomalie depuis un rapprochement
 * confirmé. Ne propose JAMAIS d'écraser une valeur existante ni d'agir sur un
 * dossier clôturé, et ne touche qu'aux champs de la liste blanche du type.
 */
export function planifierRapprochement(
  type: string,
  statutDossier: string,
  dossier: { montantISA: string | null; referenceISA: string | null; montantCompta: string | null; referenceCompta: string | null; dateRapprochement: string | null },
  ligne: LignePreuve,
): PlanCorrection {
  const def = TYPE_PAR_CODE[type];
  if (!def) return { ok: false, raison: `Type inconnu : ${type}` };
  if (!TYPES_CORRIGEABLES.has(type)) return { ok: false, raison: `Type sans mécanisme de preuve : ${type}` };
  if (DOSSIERS_VERROUILLES.has(statutDossier)) {
    return { ok: false, raison: `Dossier clôturé (${statutDossier}) : aucune correction de champ` };
  }
  if (!estPreuveValide(ligne)) {
    return { ok: false, raison: 'Preuve insuffisante : rapprochement non confirmé ou non-correspondance' };
  }
  const champs: ChampCorrection[] = [];
  const poser = (champ: string, ancien: string | null, nouveau: string) => {
    if (ancien === null && nouveau !== null) champs.push({ champ, ancien, nouveau });
  };
  poser('montantISA', dossier.montantISA, ligne.montantISA);
  poser('referenceISA', dossier.referenceISA, ligne.referenceISA);
  poser('montantCompta', dossier.montantCompta, ligne.montantCompta);
  poser('referenceCompta', dossier.referenceCompta, ligne.referenceCompta);
  poser('dateRapprochement', dossier.dateRapprochement, new Date(ligne.date).toISOString());
  // Périmètre du type : seuls les champs de la liste blanche du type sont
  // posés (les propositions hors périmètre sont filtrées — chaque anomalie
  // corrige SON constat ; idempotent entre types qui se recouvrent).
  const permises = champs.filter(c => def.champsCorrigibles.includes(c.champ));
  if (permises.length === 0) return { ok: false, raison: 'Rien à compléter : champs déjà renseignés ou hors périmètre du type' };
  return {
    ok: true,
    champs: permises,
    preuveId: ligne.id,
    preuve: `Rapprochement CONFIRMÉ × CORRESPONDANCE du ${new Date(ligne.date).toISOString().slice(0, 10)} (critère fiable : numéro de dossier) — montantISA=${ligne.montantISA ?? '—'}, montantCompta=${ligne.montantCompta ?? '—'}`,
  };
}

/**
 * Planifie l'attribution du gestionnaire technique : preuve = entrée
 * d'historique PORTANT SON AUTEUR (auteurId fiable, ou nom exact correspondant
 * à UN SEUL utilisateur actif du service TECHNIQUE). Aucun nom n'est jamais
 * deviné, déduit ou attribué automatiquement sans correspondance certaine.
 */
export function planifierGestionnaire(
  statutDossier: string,
  gestionnaireActuel: string | null,
  preuve: { auteurId: string | null; auteurNom: string | null; date: string },
  utilisateur: { id: string; nom: string; prenom: string | null; role: string; actif: boolean } | null,
): PlanCorrection {
  if (DOSSIERS_VERROUILLES.has(statutDossier)) {
    return { ok: false, raison: `Dossier clôturé (${statutDossier}) : aucune correction de champ` };
  }
  if (gestionnaireActuel !== null) return { ok: false, raison: 'Gestionnaire déjà renseigné' };
  if (!preuve.auteurId && !preuve.auteurNom) {
    return { ok: false, raison: 'Preuve insuffisante : aucun auteur identifiable dans l\u2019historique' };
  }
  if (preuve.auteurId) {
    if (!utilisateur || utilisateur.id !== preuve.auteurId || !utilisateur.actif) {
      return { ok: false, raison: 'Auteur d\u2019historique introuvable ou inactif' };
    }
  } else if (!utilisateur || !utilisateur.actif || utilisateur.role !== 'TECHNIQUE') {
    return { ok: false, raison: 'Nom d\u2019auteur sans correspondance unique et active dans le service Technique' };
  }
  return {
    ok: true,
    champs: [{ champ: 'gestionnaireTechniqueId', ancien: null, nouveau: utilisateur.id }],
    preuveId: utilisateur.id,
    preuve: `Entrée d\u2019historique du ${preuve.date.slice(0, 10)} portant l\u2019auteur identifié (${utilisateur.nom}${utilisateur.prenom ? ' ' + utilisateur.prenom : ''}, ${utilisateur.role} actif)`,
  };
}

/** Normalise un nom complet pour comparaison exacte (même règle que la
 * détection SQL : accents retirés, espaces réduits, minuscules). */
export function normaliserNomComplet(nom: string, prenom: string | null | undefined): string {
  return `${nom} ${prenom ?? ''}`
    .replace(/\s+/g, ' ').trim()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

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
