// ─── Audit 16/12/2026 — Référentiel du suivi des anomalies (PUR) ─────────────
// Types d'anomalies, états de traitement, matrice de transitions, services
// responsables et actions autorisées. Importable côté client ET serveur
// (aucun import Node) — la même source fait vivre l'UI et les gardes API.
// Règles du mandat :
//   • une anomalie ne se régularise qu'après vérification (étape A_VALIDER) ;
//   • aucune action ne modifie le statut, les montants vérifiés ou les
//     décisions des dossiers ;
//   • une information inconnue reste inconnue (NON_REGULARISABLE conservé
//     visible, jamais supprimé).

export type ServiceAnomalie = 'ACCUEIL' | 'TECHNIQUE' | 'COMPTABILITE' | 'DIRECTION' | 'AUDIT';

export type EtatAnomalie =
  | 'A_TRAITER'
  | 'EN_COURS_VERIFICATION'
  | 'INFORMATION_A_COMPLETER'
  | 'EN_ATTENTE_DECISION'
  | 'A_VALIDER'
  | 'REGULARISE'
  | 'NON_REGULARISABLE';

export type PrioriteAnomalie = 'HAUTE' | 'MOYENNE' | 'BASSE';

export type ActionAnomalie =
  | 'PRISE_EN_CHARGE'
  | 'COMMENTAIRE'
  | 'VALIDER'             // étape de vérification : A_VALIDER → REGULARISE
  | 'RETOUR_VERIFICATION' // validation refusée : A_VALIDER → EN_COURS_VERIFICATION
  | 'CONFIRMER_LIEN'          // ACCUEIL — bénéficiaire : fiche liée confirmée
  | 'RETABLIR_LIEN'           // ACCUEIL — rattacher la bonne fiche assuré
  | 'CORRIGER_NOM_SAI'        // ACCUEIL — corriger le nom bénéficiaire saisi
  | 'EVALUER_PIECES'          // ACCUEIL — réévaluer depuis les justificatifs réels
  | 'PIECE_NON_APPLICABLE'    // ACCUEIL — pièce déclarée non applicable (règles métier)
  | 'SAISIR_REFERENCE_RD'     // ACCUEIL — référence RD réelle (doublons refusés)
  | 'SAISIR_RAPPROCHEMENT'    // COMPTABILITE — montants ISA/Compta + date
  | 'DECISION_DIRECTION'      // DIRECTION — arbitrage des EN_PAIEMENT
  | 'SAISIR_MONTANT_IMPORT'   // COMPTABILITE — montant ISA/SAGE retrouvé
  | 'RECONSTITUER_REJET'      // AUDIT — reconstitution identifiée comme telle (preuve externe)
  | 'CONSTAT_IRRECUPERABLE'   // AUDIT — informations historiques irrécupérables
  | 'CONSTAT_CHRONOLOGIE'     // AUDIT — chronologie d'origine non réécritable
  | 'CONFIRMER_PAIEMENT'      // COMPTABILITE — confirmer le montant réellement réglé (sans modifier)
  | 'ATTRIBUER_TECHNIQUE'     // TECHNIQUE — attribution manuelle confirmée
  | 'TECHNIQUE_NON_IDENTIFIE';// TECHNIQUE — GESTIONNAIRE HISTORIQUE NON IDENTIFIÉ

export const ETATS_ANOMALIE: EtatAnomalie[] = [
  'A_TRAITER',
  'EN_COURS_VERIFICATION',
  'INFORMATION_A_COMPLETER',
  'EN_ATTENTE_DECISION',
  'A_VALIDER',
  'REGULARISE',
  'NON_REGULARISABLE',
];

export const ETAT_LABELS: Record<EtatAnomalie, string> = {
  A_TRAITER: 'À traiter',
  EN_COURS_VERIFICATION: 'En cours de vérification',
  INFORMATION_A_COMPLETER: 'Information à compléter',
  EN_ATTENTE_DECISION: 'En attente de décision',
  A_VALIDER: 'À valider',
  REGULARISE: 'Régularisé',
  NON_REGULARISABLE: 'Non régularisable',
};

/** Matrice de transitions (clé = état courant). Les états clôturés
 * (REGULARISE, NON_REGULARISABLE) n'admettent plus de transition — ils
 * restent visibles pour toujours, avec leur motif. Un COMMENTAIRE reste
 * possible dans tous les états sans transition. */
export const TRANSITIONS_ETAT: Record<EtatAnomalie, EtatAnomalie[]> = {
  A_TRAITER: ['EN_COURS_VERIFICATION', 'INFORMATION_A_COMPLETER', 'EN_ATTENTE_DECISION', 'A_VALIDER', 'NON_REGULARISABLE'],
  EN_COURS_VERIFICATION: ['INFORMATION_A_COMPLETER', 'EN_ATTENTE_DECISION', 'A_VALIDER', 'NON_REGULARISABLE'],
  INFORMATION_A_COMPLETER: ['EN_COURS_VERIFICATION', 'EN_ATTENTE_DECISION', 'A_VALIDER', 'NON_REGULARISABLE'],
  EN_ATTENTE_DECISION: ['INFORMATION_A_COMPLETER', 'A_VALIDER', 'NON_REGULARISABLE'],
  A_VALIDER: ['REGULARISE', 'EN_COURS_VERIFICATION'],
  REGULARISE: [],
  NON_REGULARISABLE: [],
};

export function transitionValide(depuis: EtatAnomalie, vers: EtatAnomalie): boolean {
  return (TRANSITIONS_ETAT[depuis] ?? []).includes(vers);
}

// ─── Types d'anomalies (codes de détection = codes de l'audit 16/12) ─────────

export interface TypeAnomalieDef {
  code: string;
  label: string;
  service: ServiceAnomalie;
  priorite: PrioriteAnomalie;
  detail: string;
  /** Actions disponibles sur ce type (PRISE_EN_CHARGE + COMMENTAIRE implicites). */
  actions: ActionAnomalie[];
  /** Champs du DOSSIER que la correction peut modifier (liste blanche — tout
   * le reste est interdit : statut, montants vérifiés, décisions, dates). */
  champsCorrigibles: string[];
}

export const TYPES_ANOMALIE: TypeAnomalieDef[] = [
  {
    code: 'BENEF_ABSENT_REFERENTIEL',
    label: 'Bénéficiaire / assuré à vérifier',
    service: 'ACCUEIL',
    priorite: 'MOYENNE',
    detail: "Le bénéficiaire saisi ne figure pas dans le référentiel assurés alors que le dossier pointe vers une fiche liée — vérifier l'identité réelle et confirmer, rattacher ou corriger la saisie.",
    actions: ['CONFIRMER_LIEN', 'RETABLIR_LIEN', 'CORRIGER_NOM_SAI'],
    champsCorrigibles: ['beneficiaire', 'assureId', 'nSS'],
  },
  {
    code: 'PIECES_DECLAREES_ABSENTES',
    label: 'Pièces justificatives manquantes',
    service: 'ACCUEIL',
    priorite: 'MOYENNE',
    detail: "Des pièces sont déclarées à la réception mais aucun justificatif n'est enregistré — déposer les pièces réelles via l'upload du dossier, ou noter la vérification / non-applicabilité / impossibilité.",
    actions: ['EVALUER_PIECES', 'PIECE_NON_APPLICABLE'],
    champsCorrigibles: [],
  },
  {
    code: 'DEMANDE_RD_MANQUANTE',
    label: 'Référence de demande RD manquante',
    service: 'ACCUEIL',
    priorite: 'MOYENNE',
    detail: "Dossier de remboursement assuré sans référence de demande — saisir la référence réelle depuis les documents sources (doublons refusés), ou signaler l'impossibilité.",
    actions: ['SAISIR_REFERENCE_RD'],
    champsCorrigibles: ['numeroDemande'],
  },
  {
    code: 'EN_PAIEMENT_SANS_RAPPROCHEMENT',
    label: 'EN_PAIEMENT sans rapprochement ISA × Comptabilité',
    service: 'COMPTABILITE',
    priorite: 'HAUTE',
    detail: "Dossier engagé EN_PAIEMENT sans rapprochement confirmé — Comptabilité saisit les montants, la Direction arbitre (confirmation, écart constaté ou dérogation justifiée). Statut du dossier inchangé tant que l'arbitrage n'est pas posé.",
    actions: ['SAISIR_RAPPROCHEMENT', 'DECISION_DIRECTION'],
    // dateRapprochement : la date du rapprochement est la date de la ligne
    // confirmée qui en constitue la preuve (comme l'ancienne action
    // SAISIR_RAPPROCHEMENT qui posait la date à la saisie des montants).
    champsCorrigibles: ['montantISA', 'referenceISA', 'montantCompta', 'referenceCompta', 'dateRapprochement'],
  },
  {
    code: 'SOURCE_ISA_SANS_MONTANT',
    label: "Montant d'import ISA manquant",
    service: 'COMPTABILITE',
    priorite: 'MOYENNE',
    detail: "Dossier marqué source ISA mais montantISA non renseigné — retrouver le montant dans les documents sources et le saisir tel quel (jamais 0 ni estimé), ou signaler l'impossibilité.",
    actions: ['SAISIR_MONTANT_IMPORT'],
    champsCorrigibles: ['montantISA', 'referenceISA'],
  },
  {
    code: 'SOURCE_SAGE_SANS_MONTANT',
    label: "Montant d'import SAGE manquant",
    service: 'COMPTABILITE',
    priorite: 'MOYENNE',
    detail: "Dossier marqué source SAGE/import-suivi mais montantCompta non renseigné — retrouver le montant dans les documents sources et le saisir tel quel (jamais 0 ni estimé), ou signaler l'impossibilité.",
    actions: ['SAISIR_MONTANT_IMPORT'],
    champsCorrigibles: ['montantCompta', 'referenceCompta'],
  },
  {
    code: 'PAYE_VALIDE_DIVERGENTS',
    label: 'Montant réglé ≠ montant validé (dossier PAYÉ)',
    service: 'COMPTABILITE',
    priorite: 'BASSE',
    detail: "Écart constaté entre montantPaye et montantValide — Comptabilité confirme le montant réellement réglé en commentaire. AUCUNE modification de montant sans justification et autorisation (dossier PAYÉ vérifié).",
    actions: ['CONFIRMER_PAIEMENT'],
    champsCorrigibles: [],
  },
  {
    code: 'STATUT_DIVERGENT_HISTORIQUE',
    label: 'Rejet sans événement historique',
    service: 'AUDIT',
    priorite: 'HAUTE',
    detail: "Dossier REJETE dont l'historique s'arrête à REÇU — la date, l'auteur et le motif du rejet sont inconnus. Ne rien inventer : reconstituer uniquement sur preuve externe (identifiée comme reconstitution), sinon constater l'irrécupérabilité.",
    actions: ['RECONSTITUER_REJET', 'CONSTAT_IRRECUPERABLE'],
    champsCorrigibles: [],
  },
  {
    code: 'HISTO_NON_CHRONO',
    label: "Chronologie de l'historique non conforme",
    service: 'AUDIT',
    priorite: 'MOYENNE',
    detail: "Événements non chronologiques dans l'historique d'origine — l'historique étant append-only, aucune réécriture n'est possible : constater après vérification.",
    actions: ['CONSTAT_CHRONOLOGIE'],
    champsCorrigibles: [],
  },
  {
    code: 'GEST_TECHNIQUE_NON_IDENTIFIE',
    label: 'Gestionnaire technique historique non identifié',
    service: 'TECHNIQUE',
    priorite: 'HAUTE',
    detail: "L'historique mentionne une intervention technique mais le gestionnaire n'est pas identifiable dans les données — attribution manuelle par le Responsable du service Technique UNIQUEMENT si l'identité est confirmée ; sinon conserver « GESTIONNAIRE HISTORIQUE NON IDENTIFIÉ ».",
    actions: ['ATTRIBUER_TECHNIQUE', 'TECHNIQUE_NON_IDENTIFIE'],
    champsCorrigibles: ['gestionnaireTechniqueId'],
  },
];

export const TYPE_PAR_CODE: Record<string, TypeAnomalieDef> = Object.fromEntries(
  TYPES_ANOMALIE.map((t) => [t.code, t]),
);

// ─── Habilitations : quel rôle agit sur quel service / quelle action ─────────

export const ROLE_ADMIN = 'ADMINISTRATEUR';
export const ROLE_DIRECTION = 'DIRECTION_GENERALE';

/** Rôles habilités à traiter les anomalies d'un service donné (l'ADMINISTRATEUR
 * est toujours habilité). Le scopage fin (un dossier affecté nominativement,
 * dossier PAYÉ verrouillé…) reste appliqué côté route. */
export const ROLES_PAR_SERVICE: Record<ServiceAnomalie, string[]> = {
  ACCUEIL: ['ACCUEIL'],
  TECHNIQUE: ['TECHNIQUE', 'RESPONSABLE_SERVICE'],
  COMPTABILITE: ['COMPTABILITE'],
  DIRECTION: [ROLE_DIRECTION],
  AUDIT: [ROLE_ADMIN],
};

export function rolePeutTraiterService(role: string, service: ServiceAnomalie): boolean {
  if (role === ROLE_ADMIN) return true;
  return (ROLES_PAR_SERVICE[service] ?? []).includes(role);
}

/** Actions réservées à la décision de direction (arbitrage EN_PAIEMENT). */
export const ACTIONS_DECISION: ActionAnomalie[] = ['DECISION_DIRECTION'];

export function rolePeutExecuterAction(role: string, action: ActionAnomalie, service: ServiceAnomalie): boolean {
  if (action === 'DECISION_DIRECTION') {
    return role === ROLE_ADMIN || role === ROLE_DIRECTION;
  }
  return rolePeutTraiterService(role, service);
}

/** Décisions de direction possibles (arbitrage du 16/12/2026, situations A/B/C). */
export const DECISIONS_DIRECTION = ['CONFIRMATION_RAPPROCHEMENT', 'ECART_CONSTATE', 'DEROGATION_AUTORISEE'] as const;
export type DecisionDirection = (typeof DECISIONS_DIRECTION)[number];

/** État posé par chaque action — undefined = l'action ne change pas l'état. */
export const ETAT_PAR_ACTION: Partial<Record<ActionAnomalie, EtatAnomalie>> = {
  PRISE_EN_CHARGE: 'EN_COURS_VERIFICATION',
  VALIDER: 'REGULARISE',
  RETOUR_VERIFICATION: 'EN_COURS_VERIFICATION',
  CONFIRMER_LIEN: 'A_VALIDER',
  RETABLIR_LIEN: 'A_VALIDER',
  CORRIGER_NOM_SAI: 'A_VALIDER',
  EVALUER_PIECES: 'A_VALIDER',
  PIECE_NON_APPLICABLE: 'A_VALIDER',
  SAISIR_REFERENCE_RD: 'A_VALIDER',
  SAISIR_RAPPROCHEMENT: 'A_VALIDER',
  DECISION_DIRECTION: 'A_VALIDER',
  SAISIR_MONTANT_IMPORT: 'A_VALIDER',
  RECONSTITUER_REJET: 'A_VALIDER',
  CONSTAT_IRRECUPERABLE: 'NON_REGULARISABLE',
  CONSTAT_CHRONOLOGIE: 'NON_REGULARISABLE',
  CONFIRMER_PAIEMENT: 'A_VALIDER',
  ATTRIBUER_TECHNIQUE: 'A_VALIDER',
  TECHNIQUE_NON_IDENTIFIE: 'NON_REGULARISABLE',
};

/** Rôles habilités à VALIDER une anomalie à l'état A_VALIDER (l'étape de
 * vérification avant régularisation) : Administration, Direction, ou un
 * utilisateur du service responsable. La route refuse en plus un dossier
 * clôturé et trace le validateur. */
export function rolePeutValider(role: string, service: ServiceAnomalie): boolean {
  return role === ROLE_ADMIN || role === ROLE_DIRECTION || rolePeutTraiterService(role, service);
}
