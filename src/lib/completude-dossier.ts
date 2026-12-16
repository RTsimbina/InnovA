// ─── Audit 16/12/2026 §7 — Indicateurs de complétude des dossiers ────────────
// Source unique du calcul : utilisée par GET /api/dossiers/[id]/detail pour
// exposer `completude` et par l'onglet Informations pour les badges par champ.
// Quatre états (mandat §7) :
//   RENSEIGNE      — information disponible et vérifiée.
//   A_RENSEIGNER   — information absente (saisie nécessaire).
//   A_VERIFIER     — information présente mais incohérente ou incertaine.
//   NON_APPLICABLE — champ qui ne concerne pas le dossier (flux, étape non
//                    atteinte, aucune donnée source n'existe).
// Règle fondamentale : une valeur par défaut injectée automatiquement n'est
// JAMAIS comptée comme renseignée — le calcul ne lit que des données réelles.

export type EtatChamp = 'RENSEIGNE' | 'A_RENSEIGNER' | 'A_VERIFIER' | 'NON_APPLICABLE';

export interface CompletudeChamp {
  etat: EtatChamp;
  /** Explication affichable au survol du badge (pourquoi cet état). */
  detail?: string;
}

export interface AnomalieCompletude {
  code: string;
  priorite: 'HAUTE' | 'MOYENNE' | 'BASSE';
  detail: string;
}

export interface CompletudeDossier {
  /** État par champ — clés stables consommées par l'onglet Informations. */
  champs: Record<string, CompletudeChamp>;
  /** % de champs applicables (≠ NON_APPLICABLE) à l'état RENSEIGNE. */
  tauxCompletude: number;
  compteurs: { renseigne: number; aRenseigner: number; aVerifier: number; nonApplicable: number };
  /** Incohérences détectées (détail de chaque A_VERIFIER structurel). */
  anomalies: AnomalieCompletude[];
}

/** Montants : number (mocks/JSON) ou Decimal Prisma (dossier brut) — les
 * deux répondent à Number(v). */
type Montant = number | string | { toString(): string };

/** Champs du dossier requis par le calcul (subset typé du DossierDetail). */
export interface DossierPourCompletude {
  statut: string;
  categorieDossier?: string | null;
  beneficiaire: string;
  assure: { nom: string; prenom?: string | null; nSS?: string | null } | null;
  nSS: string | null;
  societe?: { nom: string } | null;
  numeroTP?: string | null;
  numeroFacture?: string | null;
  nombreFactures?: number | null;
  numeroDemande?: string | null;
  nombrePiecesDeclare?: number | null;
  montantReclame: Montant;
  montantValide?: Montant | null;
  montantPaye?: Montant | null;
  /** Rapprochement ISA × Comptabilité (circuit cible §1). */
  montantISA?: Montant | null;
  montantCompta?: Montant | null;
  dateRapprochement?: string | Date | null;
  dateSoins?: string | Date | null;
  prestataire?: { nom: string } | null;
  prestataireLegacy?: string | null;
  moyenPaiement?: string | null;
  datePaiement?: string | Date | null;
  referencePaiement?: string | null;
  gestionnaireAccueil?: { nom: string } | null;
  gestionnaireTechnique?: { nom: string } | null;
  gestionnaireCompta?: { nom: string } | null;
  createur?: { nom: string } | null;
  historiqueParsed: { date: string; statut: string; commentaire?: string }[];
  factures?: { numeroFacture: string; montant: Montant; statut: string }[];
  nbJustificatifs?: number;
  dicEnAttente?: number;
}

const R = 'RENSEIGNE' as const;
const AR = 'A_RENSEIGNER' as const;
const AV = 'A_VERIFIER' as const;
const NA = 'NON_APPLICABLE' as const;

// Statuts du circuit (src/lib/statuts.ts) — miroir local pour rester pur.
const ST_POST_VALIDE = new Set(['EN_COMPTABILITE', 'TRANSMIS_DCI_COMPTA', 'EN_PAIEMENT', 'PAYE']);
const FLUX_TP = 'REGLEMENT_PRESTATAIRE';

const estVide = (v: string | null | undefined): boolean => !v || !String(v).trim();

export function calculerCompletude(d: DossierPourCompletude): CompletudeDossier {
  const champs: Record<string, CompletudeChamp> = {};
  const anomalies: AnomalieCompletude[] = [];
  // Robustesse (réponses legacy / mocks partiels) : aucun accès direct à un
  // champ requis — tout champ absent est traité comme « à renseigner ».
  const statut = d.statut ?? '';
  const beneficiaire = d.beneficiaire ?? '';
  const historique = d.historiqueParsed ?? [];
  const fluxTP = d.categorieDossier === FLUX_TP;
  const factures = d.factures ?? [];
  const hStatuts = historique.map((e) => e?.statut).filter(Boolean) as string[];
  const dernierH = hStatuts[hStatuts.length - 1] ?? null;

  // ── A. Bénéficiaire & assuré ──
  champs.beneficiaire = estVide(beneficiaire)
    ? { etat: AR, detail: 'Nom du bénéficiaire absent' }
    : { etat: R };
  champs.assure = d.assure ? { etat: R } : { etat: AR, detail: 'Aucune fiche assuré rattachée' };
  // Incohérence bénéficiaire ↔ assuré lié (§4A : ne pas décider arbitrairement
  // lequel est correct — signaler pour vérification).
  const nomAssureLie = d.assure ? `${d.assure.prenom ?? ''} ${d.assure.nom ?? ''}`.trim().toLowerCase() : '';
  const nomBenef = beneficiaire.trim().toLowerCase();
  if (d.assure && nomBenef && nomAssureLie && nomBenef !== nomAssureLie) {
    anomalies.push({
      code: 'BENEF_ASSURE_DIVERGENT',
      priorite: 'MOYENNE',
      detail: `Le bénéficiaire « ${beneficiaire} » ne correspond pas à l'assuré rattaché (${d.assure.prenom ?? ''} ${d.assure.nom ?? ''}) — vérifier le lien avant tout traitement`,
    });
  }
  champs.nSS = d.nSS
    ? { etat: R }
    : { etat: AR, detail: 'N° de sécurité sociale absent du dossier et de la fiche assuré' };
  champs.societe = d.societe?.nom ? { etat: R } : { etat: AR };

  // ── B. Détails du dossier (flux TP : TP/facture obligatoires ; flux RD : N/A) ──
  champs.numeroTP = d.numeroTP
    ? { etat: R }
    : fluxTP
      ? { etat: AR, detail: 'Dossier de règlement prestataire sans numéro TP' }
      : { etat: NA, detail: 'Flux remboursement assuré — sans numéro TP' };
  champs.numeroFacture = d.numeroFacture
    ? { etat: R }
    : fluxTP
      ? { etat: AR, detail: 'Numéro de facture prestataire absent' }
      : { etat: NA };
  champs.nombreFactures = d.nombreFactures != null
    ? { etat: R }
    : fluxTP ? { etat: AR } : { etat: NA };
  champs.numeroDemande = d.numeroDemande
    ? { etat: R }
    : fluxTP ? { etat: NA } : { etat: AR, detail: 'Référence de la demande de remboursement absente' };
  champs.montantReclame = d.montantReclame != null ? { etat: R } : { etat: AR };

  // Somme des factures vs montant réclamé (§4C — contrôle TP)
  const somme = factures.reduce((s, f) => s + Number(f.montant), 0);
  if (factures.length > 0 && Math.abs(somme - Number(d.montantReclame)) > 0.001) {
    anomalies.push({
      code: 'SOMME_FACTURES_DIVERGENTE',
      priorite: 'HAUTE',
      detail: `Somme des factures (${somme.toFixed(2)}) ≠ montant réclamé (${Number(d.montantReclame).toFixed(2)})`,
    });
  }
  if (factures.length > 0 && d.nombreFactures != null && d.nombreFactures !== factures.length) {
    anomalies.push({
      code: 'NOMBRE_FACTURES_DIVERGENT',
      priorite: 'HAUTE',
      detail: `${d.nombreFactures} facture(s) déclarée(s) mais ${factures.length} enregistrée(s)`,
    });
  }
  if (fluxTP && factures.length === 0) {
    anomalies.push({
      code: 'FACTURES_ABSENTES',
      priorite: 'HAUTE',
      detail: 'Dossier de règlement prestataire sans facture individuelle enregistrée',
    });
  }

  // ── D. Soins & paiement ──
  champs.dateSoins = d.dateSoins ? { etat: R } : { etat: AR };
  champs.prestataire = d.prestataire?.nom || d.prestataireLegacy ? { etat: R } : { etat: AR };
  // Moyen de paiement : exigé seulement quand le paiement est engagé/clos
  // (§4D — « pas de dossier payé sans moyen confirmé par la Comptabilité »).
  champs.moyenPaiement = d.moyenPaiement
    ? { etat: R }
    : ST_POST_VALIDE.has(statut)
      ? { etat: AR, detail: 'Paiement engagé sans moyen de paiement confirmé' }
      : { etat: NA, detail: 'Étape de paiement non atteinte' };
  champs.datePaiement = d.datePaiement ? { etat: R }
    : statut === 'PAYE' ? { etat: AR, detail: 'Dossier PAYE sans date de paiement' } : { etat: NA };
  champs.referencePaiement = d.referencePaiement ? { etat: R }
    : statut === 'PAYE' ? { etat: AR, detail: 'Dossier PAYE sans référence de paiement' } : { etat: NA };
  champs.montantPaye = d.montantPaye != null ? { etat: R }
    : statut === 'PAYE' ? { etat: AR, detail: 'Dossier PAYE sans montant payé' } : { etat: NA };
  if (statut === 'PAYE' && (!d.datePaiement || !d.referencePaiement || d.montantPaye == null)) {
    anomalies.push({ code: 'PAYE_INCOMPLET', priorite: 'HAUTE', detail: 'Dossier PAYE sans date, montant ou référence de paiement' });
  }
  // EN_PAIEMENT sans rapprochement confirmé = dérogation (arbitrage 16/12/2026, option B)
  if (statut === 'EN_PAIEMENT' && (d.montantISA == null || d.montantCompta == null || d.dateRapprochement == null)) {
    anomalies.push({
      code: 'EN_PAIEMENT_SANS_RAPPROCHEMENT',
      priorite: 'HAUTE',
      detail: 'Dossier engagé EN_PAIEMENT sans rapprochement ISA × Comptabilité confirmé — dérogation à justifier (liste d\u2019attente de rapprochement)',
    });
  }

  // ── E. Gestionnaires et responsabilités ──
  champs.gestAccueil = d.gestionnaireAccueil?.nom
    ? { etat: R }
    : { etat: AV, detail: 'Dossier sans gestionnaire accueil identifié' };
  const passageTechnique = hStatuts.includes('VALIDE') || Boolean(d.gestionnaireTechnique?.nom);
  champs.gestTechnique = d.gestionnaireTechnique?.nom
    ? { etat: R }
    : statut === 'RECU'
      ? { etat: NA, detail: 'Dossier pas encore transmis au service technique' }
      : passageTechnique
        ? { etat: AV, detail: 'Dossier traité techniquement mais gestionnaire non identifiable dans l\u2019historique — à attribuer manuellement' }
        : { etat: NA };
  champs.gestCompta = d.gestionnaireCompta?.nom
    ? { etat: R }
    : ST_POST_VALIDE.has(statut)
      ? { etat: AV, detail: 'Dossier engagé en comptabilité sans gestionnaire identifié' }
      : { etat: NA, detail: 'Étape comptabilité non atteinte' };
  if (ST_POST_VALIDE.has(statut) && !d.gestionnaireCompta?.nom) {
    anomalies.push({ code: 'GEST_COMPTA_MANQUANT', priorite: 'HAUTE', detail: `Dossier ${statut} sans gestionnaire comptabilité identifié` });
  }
  champs.createur = d.createur?.nom ? { etat: R } : { etat: AV, detail: 'Créateur du dossier non identifié' };

  // ── F. DIC (aucune transmission créée fictivement — §4F) ──
  champs.dicia = (d.dicEnAttente ?? 0) > 0 || hStatuts.includes('TRANSMIS_DCI_COMPTA')
    ? { etat: R }
    : { etat: NA, detail: 'Aucune transmission DIC/DCI pour ce dossier' };

  // ── G. Historique (§4G : le statut courant doit être reflété) ──
  champs.historique = historique.length > 0 ? { etat: R } : { etat: AR };
  if (dernierH && dernierH !== statut && !(statut === 'EN_PAIEMENT' && dernierH === 'EN_COMPTABILITE')) {
    anomalies.push({
      code: 'STATUT_DIVERGENT_HISTORIQUE',
      priorite: dernierH === 'RECU' && statut === 'REJETE' ? 'HAUTE' : 'MOYENNE',
      detail: `Statut courant ${statut} mais dernier événement historique « ${dernierH} »`,
    });
  }

  // ── H. Pièces justificatives (§4H : signaler l'écart, ne rien créer) ──
  const nbJust = d.nbJustificatifs ?? 0;
  const declarees = d.nombrePiecesDeclare ?? 0;
  if (declarees > 0 && nbJust === 0) {
    champs.pieces = { etat: AR, detail: `${declarees} pièce(s) déclarée(s) à la réception mais aucun justificatif enregistré` };
    anomalies.push({ code: 'PIECES_DECLAREES_ABSENTES', priorite: 'MOYENNE', detail: `${declarees} pièce(s) déclarée(s) mais aucun justificatif enregistré — dépôt/scanner nécessaire` });
  } else if (nbJust > 0) {
    champs.pieces = { etat: R };
  } else {
    champs.pieces = { etat: NA, detail: 'Aucune pièce déclarée' };
  }

  // ── Compteurs & taux (les NON_APPLICABLE sortent du dénominateur) ──
  const compteurs = { renseigne: 0, aRenseigner: 0, aVerifier: 0, nonApplicable: 0 };
  for (const c of Object.values(champs)) compteurs[c.etat === R ? 'renseigne' : c.etat === AR ? 'aRenseigner' : c.etat === AV ? 'aVerifier' : 'nonApplicable']++;
  const applicables = compteurs.renseigne + compteurs.aRenseigner + compteurs.aVerifier;
  const tauxCompletude = applicables > 0 ? Math.round((compteurs.renseigne / applicables) * 100) : 100;

  return { champs, tauxCompletude, compteurs, anomalies };
}
