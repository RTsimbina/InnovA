/**
 * regles-correction.ts — Règles PURES de l'alignement des données (mandat 16/12/2026).
 * ────────────────────────────────────────────────────────────────────────────
 * Planification des corrections contrôlées : preuve obligatoire, liste blanche
 * par type d'anomalie, jamais d'écrasement, jamais de dossier clôturé. Module
 * SANS accès base (importable en test) — scripts/corriger-donnees.ts l'utilise
 * pour exécuter le plan.
 */

import { TYPE_PAR_CODE } from '../src/lib/anomalies-referentiels';

export const AUTEUR = 'Alignement des données (script contrôlé 16/12/2026)';
/** Dossiers clôturés : jamais de correction de champ (même règle que les
 * gardes de régularisation — un dossier PAYÉ ou REJETÉ est historisé clos). */
export const DOSSIERS_VERROUILLES = new Set(['PAYE', 'REJETE']);
/** Types disposant d'un mécanisme de PREUVE interne (les autres sont signalés
 * pour intervention humaine — jamais corrigés automatiquement). */
export const TYPES_CORRIGEABLES = new Set([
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
 * d'historique PORTANT SON AUTEUR (auteurId fiable résolu vers un utilisateur
 * actif, ou nom d'auteur exact). La valeur posée est celle du RÉFÉRENTIEL
 * Gestionnaire (service TECHNIQUE) dont le nom correspond EXACTEMENT —
 * gestionnaireTechniqueId référence la table Gestionnaire, jamais Utilisateur.
 * Aucun nom n'est jamais deviné ni attribué sans correspondance certaine.
 */
export function planifierGestionnaire(
  statutDossier: string,
  gestionnaireActuel: string | null,
  preuve: { auteurId: string | null; auteurNom: string | null; date: string },
  gestionnaire: { id: string; nom: string; service: string } | null,
): PlanCorrection {
  if (DOSSIERS_VERROUILLES.has(statutDossier)) {
    return { ok: false, raison: `Dossier clôturé (${statutDossier}) : aucune correction de champ` };
  }
  if (gestionnaireActuel !== null) return { ok: false, raison: 'Gestionnaire déjà renseigné' };
  if (!preuve.auteurId && !preuve.auteurNom) {
    return { ok: false, raison: 'Preuve insuffisante : aucun auteur identifiable dans l\u2019historique' };
  }
  if (!gestionnaire || gestionnaire.service !== 'TECHNIQUE') {
    return { ok: false, raison: 'Auteur d\u2019historique sans correspondance EXACTE unique dans le référentiel Gestionnaire (service Technique)' };
  }
  return {
    ok: true,
    champs: [{ champ: 'gestionnaireTechniqueId', ancien: null, nouveau: gestionnaire.id }],
    preuveId: gestionnaire.id,
    preuve: `Entrée d\u2019historique du ${preuve.date.slice(0, 10)} portant l\u2019auteur identifié — correspondance exacte dans le référentiel Gestionnaire (service Technique : ${gestionnaire.nom})`,
  };
}

/** Normalise un nom complet pour comparaison exacte (même règle que la
 * détection SQL : accents retirés, espaces réduits, minuscules). */
export function normaliserNomComplet(nom: string, suffixe: string | null | undefined = ''): string {
  return `${nom} ${suffixe ?? ''}`
    .replace(/\s+/g, ' ').trim()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}
