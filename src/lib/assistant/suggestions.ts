import { db } from '@/lib/db';
import type { AssistantContext, RoleType } from './types';
import { questionParId } from './catalog';
import { scopeAssure, scopeSociete, scopePrestataire } from './questions/scope';
import { perimetreDuContexte } from './questions/service';
import { STATUTS_EN_COURS, STATUTS_ATTENTE, enNombre, fmtAr } from './results';
import { findRetards, findAnomalies } from '@/lib/kpi-queries';

// ─── Suggestions intelligentes de l'assistant (100 % serveur, données réelles) ─
//
// Chaque suggestion est CALCULÉE à partir des données de la base dans le
// périmètre de l'utilisateur connecté :
//   - une suggestion n'est affichée QUE si la donnée qui la justifie existe
//     réellement (jamais d'alerte sans vérification des données) ;
//   - chaque suggestion référence une question du catalogue appartenant au
//     rôle de l'utilisateur (vérifié à l'assemblage — rien d'exécutable hors
//     du périmètre, le moteur re-vérifie à l'exécution) ;
//   - les listes statiques (FAQ / rapports) sont des sélections curatées du
//     catalogue du rôle — elles n'exposent aucune donnée, seulement des
//     questions cliquables.
//
// Aucune écriture, aucun envoi externe : les mesures sont des COUNT/aggregate
// bornés (pas de scan complet).

// ─── Types publics ───────────────────────────────────────────────────────────

export type GroupeSuggestion = 'FAQ' | 'ACTIVITES' | 'ALERTES' | 'RAPPORTS' | 'PRIORISATION';

export type PrioriteSuggestion = 'HAUTE' | 'MOYENNE' | 'BASSE';

export interface SuggestionDef {
  /** Identifiant de question du catalogue (ex : DG_DOSSIERS_RETARD) */
  questionId: string;
  /** Libellé réel de la question (résolu depuis le catalogue côté serveur) */
  question?: string;
  groupe: GroupeSuggestion;
  /** Pourquoi cette suggestion est proposée — résumé de la donnée réelle
   *  (absent pour les sélections statiques FAQ / rapports) */
  raison?: string;
  urgence?: 'HAUTE' | 'MOYENNE';
  /** Niveau de priorité affiché (dérivé de urgence, BASSE par défaut) */
  priorite?: PrioriteSuggestion;
  /** Date de calcul de la suggestion (ISO — l'information peut vieillir) */
  date?: string;
  /** Identifiant de traçabilité stable (questionId + empreinte des mesures) */
  traceId?: string;
  /** Paramètres préremplis proposés avec la question (optionnels) */
  params?: Record<string, string>;
}

export interface SuggestionsParGroupe {
  faq: SuggestionDef[];
  activites: SuggestionDef[];
  alertes: SuggestionDef[];
  rapports: SuggestionDef[];
  /** Recommandations de priorisation : alertes puis activités, classées */
  priorisation: SuggestionPriorisee[];
}

export interface SuggestionPriorisee extends SuggestionDef {
  /** Rang dans le plan d'action (1 = à traiter en premier) */
  rang: number;
}

// ─── Listes statiques curatées (FAQ / Analyse & rapports) ────────────────────
// Sélections de questions SANS paramètre requis (cartes cliquables qui
// s'exécutent directement). Validées contre le catalogue à l'assemblage.

const FAQ_PAR_ROLE: Partial<Record<RoleType, string[]>> = {
  ADMINISTRATEUR: ['ADMIN_DOSSIERS_OUVERTS', 'ADMIN_REPARTITION_STATUT', 'ADMIN_TOTAL_REMBOURSEMENTS', 'ADMIN_UTILISATEURS_ACTIFS'],
  DIRECTION_GENERALE: ['DG_VUE_ENSEMBLE', 'DG_DOSSIERS_OUVERTS', 'DG_TOTAL_REMBOURSEMENTS', 'DG_CONTRATS_ACTIFS'],
  RESPONSABLE_SERVICE: ['RS_SERVICE_PERIMETRE', 'RS_DOSSIERS_ATTENTE', 'RS_CHARGE_COLLABORATEURS', 'RS_PERFORMANCE_PERIODE'],
  ACCUEIL: ['ACCUEIL_DOSSIERS_AUJOURDHUI', 'ACCUEIL_DOSSIERS_ATTENTE', 'ACCUEIL_ASSURES_TOTAL', 'ACCUEIL_CONTRATS_ACTIFS'],
  TECHNIQUE: ['TECH_PRESTATAIRES_ACTIFS', 'TECH_ACTES_ACTIFS', 'TECH_BAREMES_ACTIFS', 'TECH_REF_RECENTES'],
  COMPTABILITE: ['COMPTA_TOTAL_FACTURES', 'COMPTA_FACTURES_IMPAYEES', 'COMPTA_TOTAL_REGLEMENTS', 'COMPTA_REMBOURSEMENTS_ATTENTE'],
  SANTE: ['CONTROLE_DOSSIERS_EN_ATTENTE', 'CONTROLE_DOSSIERS_PIECES_ATTENTE', 'CONTROLE_MONTANT_VALIDE', 'CONTROLE_REPARTITION_STATUT'],
  PORTAIL_CLIENT: ['ASSURE_DOSSIERS_EN_COURS', 'ASSURE_REMBOURSEMENTS_REUS', 'ASSURE_GARANTIES', 'ASSURE_MON_PROFIL'],
  CONTACT_ENTREPRISE: ['ENTREPRISE_TOTAL_ASSURES', 'ENTREPRISE_DOSSIERS_EN_COURS', 'ENTREPRISE_CONTRATS_ACTIFS', 'ENTREPRISE_TOTAL_REMBOURSEMENTS'],
  PRESTATAIRE: ['PRESTATAIRE_TOTAL_FACTURES', 'PRESTATAIRE_FACTURES_ATTENTE_PAIEMENT', 'PRESTATAIRE_TOTAL_PRESTATIONS', 'PRESTATAIRE_SITUATION_PAIEMENT'],
};

const RAPPORTS_PAR_ROLE: Partial<Record<RoleType, string[]>> = {
  ADMINISTRATEUR: ['ADMIN_EVOLUTION_REMBOURSEMENTS', 'ADMIN_SOCIETES_TOP_DOSSIERS', 'ADMIN_PRESTATAIRES_TOP', 'ADMIN_REPARTITION_STATUT'],
  DIRECTION_GENERALE: ['DG_EVOLUTION_REMBOURSEMENTS', 'DG_ACTIVITE_PERIODE', 'DG_SOCIETES_TOP_CONSO', 'DG_PLAFONDS_TENSION'],
  RESPONSABLE_SERVICE: ['RS_PERFORMANCE_PERIODE', 'RS_DELAI_MOYEN', 'RS_EVOLUTION_MENSUELLE', 'RS_PRESTATAIRES_TOP'],
  ACCUEIL: ['ACCUEIL_DOSSIERS_PAR_STATUT', 'ACCUEIL_ACTIVITE_AUJOURDHUI', 'ACCUEIL_DEMANDES_A_TRAITER', 'ACCUEIL_DOSSIERS_MAJ_RECENTS'],
  TECHNIQUE: ['TECH_MODIFS_PARAMETRAGE', 'TECH_PARAMS_RECENTS', 'TECH_ACTES_PARAMETRES', 'TECH_CONTRATS_MAJ_TECHNIQUE'],
  COMPTABILITE: ['COMPTA_EVOLUTION_FACTURES', 'COMPTA_EVOLUTION_REGLEMENTS', 'COMPTA_RESTANT_PAR_SOCIETE', 'COMPTA_TOTAL_DEPENSES_MEDICALES'],
  SANTE: ['CONTROLE_EVOLUTION_CONTROLES', 'CONTROLE_MONTANT_CONTROLE', 'CONTROLE_ACTES_TOP', 'CONTROLE_PRESTATAIRES_TOP'],
  PORTAIL_CLIENT: ['ASSURE_HISTORIQUE_REMBOURSEMENTS', 'ASSURE_TOTAL_PRESTATIONS_PERIODE', 'ASSURE_PRESTATAIRES_CONSULTES', 'ASSURE_PRESTATIONS_UTILISEES'],
  CONTACT_ENTREPRISE: ['ENTREPRISE_EVOLUTION_REMBOURSEMENTS', 'ENTREPRISE_ACTES_TOP', 'ENTREPRISE_PRESTATAIRES_TOP', 'ENTREPRISE_EVOLUTION_UTILISATION'],
  PRESTATAIRE: ['PRESTATAIRE_EVOLUTION_ACTIVITE', 'PRESTATAIRE_ACTES_TOP', 'PRESTATAIRE_ACTES_PERIODE', 'PRESTATAIRE_PRESTATIONS_PERIODE'],
};

/** Sélection statique du rôle, validée contre le catalogue (id inconnu → retiré). */
export function listesStatiques(role: RoleType): { faq: SuggestionDef[]; rapports: SuggestionDef[] } {
  const versSuggestion = (questionId: string, groupe: GroupeSuggestion): SuggestionDef | null => {
    const q = questionParId(questionId);
    if (!q || q.role !== role || q.params.some((p) => p.required)) return null;
    return { questionId, question: q.question, groupe };
  };
  return {
    faq: (FAQ_PAR_ROLE[role] ?? []).map((id) => versSuggestion(id, 'FAQ')).filter((s): s is SuggestionDef => s !== null),
    rapports: (RAPPORTS_PAR_ROLE[role] ?? []).map((id) => versSuggestion(id, 'RAPPORTS')).filter((s): s is SuggestionDef => s !== null),
  };
}

// ─── Mesures (entrées des règles — plaines, testables sans base) ─────────────

export interface MesuresAccueil { nbAReceptionner: number; nbAttenteLongue: number; nbContratsEcheance: number; }
export interface MesuresSante { nbEnAnalyse: number; nbAttenteLongue: number; nbSansJustificatif: number; nbDicAttente: number; }
export interface MesuresTechnique { nbPrestatairesIncomplets: number; nbOperationsSensibles: number; }
export interface MesuresComptabilite { nbRemboursementsAttente: number; montantImpaye: number; }
export interface MesuresAdmin { nbAttente: number; montantImpaye: number; nbRetards: number; nbAnomalies: number; }
export interface MesuresDirection { nbOuverts: number; nbEnPaiement: number; nbRetards: number; nbContratsEcheance: number; }
export interface MesuresService { nbAttente: number; nbAAssigner: number; nbRetours: number; nbRetards: number; nbDicAttente: number; }
export interface MesuresAssure { nbEnCours: number; nbSansPieces: number; }
export interface MesuresEntreprise { nbEnCours: number; nbAppelsEnAttente: number; nbContratsEcheance: number; }
export interface MesuresPrestataire { nbAttentePaiement: number; montantRestant: number; }

// ─── Règles pures par rôle (condition réelle → suggestion) ───────────────────

export function reglesAccueil(m: MesuresAccueil): SuggestionDef[] {
  const r: SuggestionDef[] = [];
  if (m.nbAReceptionner > 0) {
    r.push({ questionId: 'ACCUEIL_DOSSIERS_ATTENTE', groupe: 'ACTIVITES', raison: `${m.nbAReceptionner} dossier(s) au statut « Reçu » attendent votre enregistrement ou vérification.` });
  }
  if (m.nbAttenteLongue > 0) {
    r.push({ questionId: 'ACCUEIL_DOSSIERS_ATTENTE_LONGTEMPS', groupe: 'ALERTES', urgence: 'HAUTE', raison: `${m.nbAttenteLongue} dossier(s) reçu(s) depuis plus de 5 jours sans avancement.` });
  }
  if (m.nbContratsEcheance > 0) {
    r.push({ questionId: 'ACCUEIL_CONTRATS_ECHEANCE', groupe: 'ALERTES', urgence: 'MOYENNE', raison: `${m.nbContratsEcheance} contrat(s) actif(s) arrive(nt) à échéance dans les 90 prochains jours.` });
  }
  return r;
}

export function reglesSante(m: MesuresSante): SuggestionDef[] {
  const r: SuggestionDef[] = [];
  if (m.nbEnAnalyse > 0) {
    r.push({ questionId: 'CONTROLE_DOSSIERS_ATTENTE_LISTE', groupe: 'ACTIVITES', raison: `${m.nbEnAnalyse} dossier(s) en analyse attendent votre contrôle médical.` });
  }
  if (m.nbDicAttente > 0) {
    r.push({ questionId: 'CONTROLE_DOSSIERS_ATTENTE_LISTE', groupe: 'ALERTES', urgence: 'HAUTE', raison: `${m.nbDicAttente} dossier(s) bloqué(s) par une DIC en attente de réponse du destinataire.` });
  }
  if (m.nbAttenteLongue > 0) {
    r.push({ questionId: 'CONTROLE_ATTENTE_LONGTEMPS', groupe: 'ALERTES', urgence: 'HAUTE', raison: `${m.nbAttenteLongue} dossier(s) en analyse depuis plus de 10 jours.` });
  }
  if (m.nbSansJustificatif > 0) {
    r.push({ questionId: 'CONTROLE_DOSSIERS_PIECES_ATTENTE', groupe: 'ALERTES', urgence: 'MOYENNE', raison: `${m.nbSansJustificatif} dossier(s) en cours sans aucun justificatif joint (pièces à demander).` });
  }
  return r;
}

export function reglesTechnique(m: MesuresTechnique): SuggestionDef[] {
  const r: SuggestionDef[] = [];
  if (m.nbPrestatairesIncomplets > 0) {
    r.push({ questionId: 'TECH_PRESTATAIRES_INCOMPLETS', groupe: 'ALERTES', urgence: 'MOYENNE', raison: `${m.nbPrestatairesIncomplets} prestataire(s) actif(s) ont des informations administratives manquantes.` });
  }
  if (m.nbOperationsSensibles > 0) {
    r.push({ questionId: 'TECH_PARAMS_A_VERIFIER', groupe: 'ACTIVITES', raison: `${m.nbOperationsSensibles} opération(s) de paramétrage sensible(s) ou critique(s) à vérifier.` });
  }
  return r;
}

export function reglesComptabilite(m: MesuresComptabilite): SuggestionDef[] {
  const r: SuggestionDef[] = [];
  if (m.nbRemboursementsAttente > 0) {
    r.push({ questionId: 'COMPTA_REMBOURSEMENTS_ATTENTE', groupe: 'ACTIVITES', raison: `${m.nbRemboursementsAttente} dossier(s) dans le circuit comptable (en comptabilité ou en paiement).` });
  }
  if (m.montantImpaye > 0) {
    r.push({ questionId: 'COMPTA_FACTURES_IMPAYEES', groupe: 'ALERTES', urgence: 'MOYENNE', raison: `${fmtAr(m.montantImpaye)} restent à payer sur les dossiers en cours.` });
  }
  return r;
}

export function reglesAdmin(m: MesuresAdmin): SuggestionDef[] {
  const r: SuggestionDef[] = [];
  if (m.nbAttente > 0) {
    r.push({ questionId: 'ADMIN_DOSSIERS_ATTENTE', groupe: 'ACTIVITES', raison: `${m.nbAttente} dossier(s) en attente de traitement (Reçu ou En analyse).` });
  }
  if (m.nbRetards + m.nbAnomalies > 0) {
    r.push({ questionId: 'ADMIN_ANOMALIES_VERIFIER', groupe: 'ALERTES', urgence: 'HAUTE', raison: `${m.nbRetards} retard(s) et ${m.nbAnomalies} anomalie(s) détectée(s) par les contrôles automatiques.` });
  }
  if (m.montantImpaye > 0) {
    r.push({ questionId: 'ADMIN_FACTURES_IMPAYEES', groupe: 'ACTIVITES', raison: `${fmtAr(m.montantImpaye)} de factures de soins restent impayés sur les dossiers en cours.` });
  }
  return r;
}

export function reglesDirection(m: MesuresDirection): SuggestionDef[] {
  const r: SuggestionDef[] = [];
  if (m.nbOuverts > 0) {
    r.push({ questionId: 'DG_DOSSIERS_OUVERTS', groupe: 'ACTIVITES', raison: `${m.nbOuverts} dossier(s) en cours de traitement sur la plateforme.` });
  }
  if (m.nbEnPaiement > 0) {
    r.push({ questionId: 'DG_DOSSIERS_EN_PAIEMENT', groupe: 'ACTIVITES', raison: `${m.nbEnPaiement} dossier(s) dans le circuit de paiement (en comptabilité ou en paiement).` });
  }
  if (m.nbRetards > 0) {
    r.push({ questionId: 'DG_DOSSIERS_RETARD', groupe: 'ALERTES', urgence: 'HAUTE', raison: `${m.nbRetards} dossier(s) dépassent le délai cible de leur étape de traitement.` });
  }
  if (m.nbContratsEcheance > 0) {
    r.push({ questionId: 'DG_CONTRATS_ECHEANCE', groupe: 'ALERTES', urgence: 'MOYENNE', raison: `${m.nbContratsEcheance} contrat(s) actif(s) expire(nt) dans les 90 prochains jours.` });
  }
  return r;
}

export function reglesService(m: MesuresService): SuggestionDef[] {
  const r: SuggestionDef[] = [];
  if (m.nbAAssigner > 0) {
    r.push({ questionId: 'RS_DOSSIERS_A_ASSIGNER', groupe: 'ACTIVITES', urgence: 'HAUTE', raison: `${m.nbAAssigner} dossier(s) du service restent sans collaborateur assigné.` });
  }
  if (m.nbDicAttente > 0) {
    r.push({ questionId: 'RS_DOSSIERS_ATTENTE', groupe: 'ALERTES', urgence: 'HAUTE', raison: `${m.nbDicAttente} dossier(s) du service bloqué(s) par une DIC en attente de réponse.` });
  }
  if (m.nbRetours > 0) {
    r.push({ questionId: 'RS_RETOURS_TRAITER', groupe: 'ACTIVITES', raison: `${m.nbRetours} dossier(s) officiellement retourné(s) au traitement du service.` });
  }
  if (m.nbAttente > 0) {
    r.push({ questionId: 'RS_DOSSIERS_ATTENTE', groupe: 'ACTIVITES', raison: `${m.nbAttente} dossier(s) dans le circuit du service.` });
  }
  if (m.nbRetards > 0) {
    r.push({ questionId: 'RS_DOSSIERS_RETARD', groupe: 'ALERTES', urgence: 'HAUTE', raison: `${m.nbRetards} dossier(s) du service dépassent le délai cible de leur étape.` });
  }
  // Écart de performance : plusieurs retards → analyser la performance de l'équipe
  if (m.nbRetards >= 3) {
    r.push({ questionId: 'RS_PERFORMANCE_PERIODE', groupe: 'ACTIVITES', urgence: 'MOYENNE', raison: `Écart de performance : ${m.nbRetards} retard(s) constaté(s) — comparez les délais réels de l'équipe aux délais cibles.` });
  }
  return r;
}

export function reglesAssure(m: MesuresAssure): SuggestionDef[] {
  const r: SuggestionDef[] = [];
  if (m.nbEnCours > 0) {
    r.push({ questionId: 'ASSURE_DOSSIERS_EN_COURS', groupe: 'ACTIVITES', raison: `${m.nbEnCours} de vos dossiers sont en cours de traitement.` });
  }
  if (m.nbSansPieces > 0) {
    r.push({ questionId: 'ASSURE_DOSSIERS_PIECES_ATTENTE', groupe: 'ALERTES', urgence: 'HAUTE', raison: `${m.nbSansPieces} de vos dossiers attendent des pièces complémentaires.` });
  }
  return r;
}

export function reglesEntreprise(m: MesuresEntreprise): SuggestionDef[] {
  const r: SuggestionDef[] = [];
  if (m.nbEnCours > 0) {
    r.push({ questionId: 'ENTREPRISE_DOSSIERS_EN_COURS', groupe: 'ACTIVITES', raison: `${m.nbEnCours} dossier(s) de votre société en cours de traitement.` });
  }
  if (m.nbAppelsEnAttente > 0) {
    r.push({ questionId: 'ENTREPRISE_FACTURES_RESTANT', groupe: 'ALERTES', urgence: 'MOYENNE', raison: `${m.nbAppelsEnAttente} appel(s) de fonds en attente de règlement.` });
  }
  if (m.nbContratsEcheance > 0) {
    r.push({ questionId: 'ENTREPRISE_CONTRATS_ECHEANCE', groupe: 'ALERTES', urgence: 'MOYENNE', raison: `${m.nbContratsEcheance} contrat(s) de votre société arrive(nt) à échéance dans les 90 prochains jours.` });
  }
  return r;
}

export function reglesPrestataire(m: MesuresPrestataire): SuggestionDef[] {
  const r: SuggestionDef[] = [];
  if (m.nbAttentePaiement > 0) {
    r.push({ questionId: 'PRESTATAIRE_FACTURES_ATTENTE_PAIEMENT', groupe: 'ACTIVITES', raison: `${m.nbAttentePaiement} de vos factures attendent un paiement.` });
  }
  if (m.montantRestant > 0) {
    r.push({ questionId: 'PRESTATAIRE_MONTANT_RESTANT', groupe: 'ACTIVITES', raison: `${fmtAr(m.montantRestant)} restent à vous percevoir sur vos dossiers en cours.` });
  }
  return r;
}

// ─── Mesures réelles (requêtes bornées, périmètre forcé) ─────────────────────

const MS_JOUR = 86_400_000;
const DEJA_5_JOURS = () => new Date(Date.now() - 5 * MS_JOUR);
const DEJA_10_JOURS = () => new Date(Date.now() - 10 * MS_JOUR);
const DANS_90_JOURS = () => new Date(Date.now() + 90 * MS_JOUR);

async function mesuresAccueil(): Promise<MesuresAccueil> {
  const [nbAReceptionner, nbAttenteLongue, nbContratsEcheance] = await Promise.all([
    db.dossier.count({ where: { statut: 'RECU' } }),
    db.dossier.count({ where: { statut: 'RECU', dateReception: { lt: DEJA_5_JOURS() } } }),
    db.contrat.count({ where: { statut: 'ACTIF', dateFin: { gte: new Date(), lte: DANS_90_JOURS() } } }),
  ]);
  return { nbAReceptionner, nbAttenteLongue, nbContratsEcheance };
}

async function mesuresSante(): Promise<MesuresSante> {
  const [nbEnAnalyse, nbAttenteLongue, nbDicAttente] = await Promise.all([
    db.dossier.count({ where: { statut: 'EN_ANALYSE' } }),
    db.dossier.count({ where: { statut: 'EN_ANALYSE', dateReception: { lt: DEJA_10_JOURS() } } }),
    // DIC en attente : demandes d'informations complémentaires sans réponse
    db.dicDemande.count({ where: { statut: 'EN_ATTENTE' } }),
  ]);
  // Pièces manquantes : même logique bornée que la question CONTROLE_DOSSIERS_PIECES_ATTENTE
  const candidats = await db.dossier.findMany({
    where: { statut: { in: STATUTS_ATTENTE } },
    select: { id: true },
    take: 500,
  });
  const ids = candidats.map((d) => d.id);
  const avecJustif = ids.length
    ? new Set((await db.justificatif.findMany({ where: { dossierId: { in: ids } }, select: { dossierId: true } })).map((j) => j.dossierId))
    : new Set<string>();
  return { nbEnAnalyse, nbAttenteLongue, nbSansJustificatif: candidats.filter((d) => !avecJustif.has(d.id)).length, nbDicAttente };
}

async function mesuresTechnique(): Promise<MesuresTechnique> {
  const [nbPrestatairesIncomplets, nbOperationsSensibles] = await Promise.all([
    db.prestataire.count({
      where: { actif: true, OR: [{ telephone: null }, { email: null }, { nif: null }, { adresse: null }] },
    }),
    db.historiqueParametre.count({ where: { niveau: { in: ['SENSIBLE', 'CRITIQUE'] } } }),
  ]);
  return { nbPrestatairesIncomplets, nbOperationsSensibles };
}

async function mesuresComptabilite(): Promise<MesuresComptabilite> {
  const [nbRemboursementsAttente, agg] = await Promise.all([
    db.dossier.count({ where: { statut: { in: ['EN_COMPTABILITE', 'EN_PAIEMENT'] } } }),
    db.dossier.aggregate({
      where: { statut: { in: STATUTS_EN_COURS } },
      _sum: { montantReclame: true, montantPaye: true },
    }),
  ]);
  const montantImpaye = enNombre(agg._sum.montantReclame) - enNombre(agg._sum.montantPaye);
  return { nbRemboursementsAttente, montantImpaye };
}

async function mesuresAdmin(): Promise<MesuresAdmin> {
  const [nbAttente, agg, retards, anomalies] = await Promise.all([
    db.dossier.count({ where: { statut: { in: STATUTS_ATTENTE } } }),
    db.dossier.aggregate({
      where: { statut: { in: STATUTS_EN_COURS } },
      _sum: { montantReclame: true, montantPaye: true },
    }),
    findRetards(),
    findAnomalies(),
  ]);
  const montantImpaye = enNombre(agg._sum.montantReclame) - enNombre(agg._sum.montantPaye);
  return { nbAttente, montantImpaye, nbRetards: retards.length, nbAnomalies: anomalies.length };
}

async function mesuresDirection(): Promise<MesuresDirection> {
  const [nbOuverts, nbEnPaiement, nbContratsEcheance, r5, r10, r15, r16, r17] = await Promise.all([
    db.dossier.count({ where: { statut: { in: STATUTS_EN_COURS } } }),
    db.dossier.count({ where: { statut: { in: ['EN_COMPTABILITE', 'EN_PAIEMENT'] } } }),
    db.contrat.count({ where: { statut: 'ACTIF', dateFin: { gte: new Date(), lte: DANS_90_JOURS() } } }),
    db.dossier.count({ where: { statut: 'RECU', dateReception: { lt: DEJA_5_JOURS() } } }),
    db.dossier.count({ where: { statut: 'EN_ANALYSE', dateReception: { lt: DEJA_10_JOURS() } } }),
    db.dossier.count({ where: { statut: 'VALIDE', dateReception: { lt: DEJA_5_JOURS() } } }),
    db.dossier.count({ where: { statut: 'EN_COMPTABILITE', dateReception: { lt: DEJA_5_JOURS() } } }),
    db.dossier.count({ where: { statut: 'EN_PAIEMENT', dateReception: { lt: DEJA_5_JOURS() } } }),
  ]);
  const nbRetards = r5 + r10 + r15 + r16 + r17;
  return { nbOuverts, nbEnPaiement, nbRetards, nbContratsEcheance };
}

async function mesuresService(ctx: AssistantContext): Promise<MesuresService | null> {
  const p = await perimetreDuContexte(ctx);
  if (!p) return null;
  const maintenant = new Date();
  const [nbAttente, nbAAssigner, nbRetours, nbDicAttente, dossiers] = await Promise.all([
    db.dossier.count({ where: { statut: { in: p.statuts } } }),
    db.dossier.count({ where: { statut: { in: p.statuts }, [p.champGestionnaire]: null } }),
    db.dossier.count({ where: { statut: { in: p.retours } } }),
    // DIC en attente, restreintes aux dossiers du périmètre du service
    db.dicDemande.count({ where: { statut: 'EN_ATTENTE', dossier: { statut: { in: p.statuts } } } }),
    db.dossier.findMany({
      where: { statut: { in: p.statuts } },
      select: { statut: true, dateReception: true },
      take: 200,
      orderBy: { dateReception: 'asc' },
    }),
  ]);
  const nbRetards = dossiers.filter((d) => (maintenant.getTime() - d.dateReception.getTime()) / MS_JOUR > (d.statut === 'EN_ANALYSE' ? 10 : 5)).length;
  return { nbAttente, nbAAssigner, nbRetours, nbDicAttente, nbRetards };
}

async function mesuresAssure(ctx: AssistantContext): Promise<MesuresAssure> {
  const { ids } = await scopeAssure(ctx);
  const [nbEnCours, dossiers] = await Promise.all([
    db.dossier.count({ where: { assureId: { in: ids }, statut: { in: STATUTS_EN_COURS } } }),
    db.dossier.findMany({
      where: { assureId: { in: ids }, statut: { in: STATUTS_ATTENTE } },
      select: { id: true },
      take: 50,
    }),
  ]);
  const idsCandidats = dossiers.map((d) => d.id);
  const avecJustif = idsCandidats.length
    ? new Set((await db.justificatif.findMany({ where: { dossierId: { in: idsCandidats } }, select: { dossierId: true } })).map((j) => j.dossierId))
    : new Set<string>();
  return { nbEnCours, nbSansPieces: dossiers.filter((d) => !avecJustif.has(d.id)).length };
}

async function mesuresEntreprise(ctx: AssistantContext): Promise<MesuresEntreprise> {
  const societeId = scopeSociete(ctx);
  const [nbEnCours, appels, nbContratsEcheance] = await Promise.all([
    db.dossier.count({ where: { societeId, statut: { in: STATUTS_EN_COURS } } }),
    db.appelDeFonds.aggregate({ where: { contrat: { societeId }, statut: 'EN_ATTENTE' }, _count: true, _sum: { montant: true } }),
    db.contrat.count({ where: { societeId, statut: 'ACTIF', dateFin: { gte: new Date(), lte: DANS_90_JOURS() } } }),
  ]);
  const montantAppels = enNombre(appels._sum.montant);
  return { nbEnCours, nbAppelsEnAttente: montantAppels > 0 ? appels._count : 0, nbContratsEcheance };
}

async function mesuresPrestataire(ctx: AssistantContext): Promise<MesuresPrestataire> {
  const prestataireId = scopePrestataire(ctx);
  const [nbAttentePaiement, agg] = await Promise.all([
    db.dossier.count({ where: { prestataireId, statut: { in: ['VALIDE', 'EN_COMPTABILITE', 'EN_PAIEMENT'] } } }),
    db.dossier.aggregate({
      where: { prestataireId, statut: { in: STATUTS_EN_COURS } },
      _sum: { montantReclame: true, montantPaye: true },
    }),
  ]);
  const montantRestant = enNombre(agg._sum.montantReclame) - enNombre(agg._sum.montantPaye);
  return { nbAttentePaiement, montantRestant };
}

// ─── Priorisation : plan d'action classé (alertes d'abord) ───────────────────

const ORDRE_PRIORITE: Record<'HAUTE' | 'MOYENNE', number> = { HAUTE: 0, MOYENNE: 1 };
const RANG_PAR_DEFAUT = 2;

/** Empreinte stable courte (djb2) — identifiant de traçabilité des suggestions. */
function empreinte(texte: string): string {
  let h = 5381;
  for (let i = 0; i < texte.length; i++) h = ((h << 5) + h + texte.charCodeAt(i)) >>> 0;
  return h.toString(36).slice(0, 8);
}

/**
 * Recommandations de priorisation : alertes puis activités justifiées,
 * rangées de 1 (à traiter en premier) à N, chaque entrée datée et traçable.
 */
export function classerPriorisation(dynamiques: SuggestionDef[], dateIso: string): SuggestionPriorisee[] {
  const justifiees = dynamiques.filter((s) => s.raison);
  justifiees.sort((a, b) =>
    ((a.urgence ? ORDRE_PRIORITE[a.urgence] : RANG_PAR_DEFAUT) - (b.urgence ? ORDRE_PRIORITE[b.urgence] : RANG_PAR_DEFAUT)) ||
    a.questionId.localeCompare(b.questionId)
  );
  return justifiees.slice(0, 5).map((s, i) => ({
    ...s,
    rang: i + 1,
    groupe: 'PRIORISATION' as const,
    priorite: s.urgence ?? 'BASSE',
    date: s.date ?? dateIso,
    traceId: s.traceId ?? `${s.questionId}:${empreinte(s.raison ?? '')}`,
  }));
}

// ─── Assemblage : mesures → règles → groupes, validé contre le catalogue ─────

/** Assemble les suggestions complètes d'un contexte (FAQ + dynamiques + rapports). */
export async function suggestionsDuContexte(ctx: AssistantContext): Promise<SuggestionsParGroupe> {
  const { faq, rapports } = listesStatiques(ctx.role);
  const dateIso = new Date().toISOString();

  let dynamiques: SuggestionDef[] = [];
  switch (ctx.role) {
    case 'ACCUEIL':
      dynamiques = reglesAccueil(await mesuresAccueil());
      break;
    case 'SANTE':
      dynamiques = reglesSante(await mesuresSante());
      break;
    case 'TECHNIQUE':
      dynamiques = reglesTechnique(await mesuresTechnique());
      break;
    case 'COMPTABILITE':
      dynamiques = reglesComptabilite(await mesuresComptabilite());
      break;
    case 'ADMINISTRATEUR':
      dynamiques = reglesAdmin(await mesuresAdmin());
      break;
    case 'DIRECTION_GENERALE':
      dynamiques = reglesDirection(await mesuresDirection());
      break;
    case 'RESPONSABLE_SERVICE': {
      const ms = await mesuresService(ctx);
      dynamiques = ms ? reglesService(ms) : [];
      break;
    }
    case 'PORTAIL_CLIENT':
      dynamiques = reglesAssure(await mesuresAssure(ctx));
      break;
    case 'CONTACT_ENTREPRISE':
      dynamiques = reglesEntreprise(await mesuresEntreprise(ctx));
      break;
    case 'PRESTATAIRE':
      dynamiques = reglesPrestataire(await mesuresPrestataire(ctx));
      break;
  }

  // Filet final : chaque suggestion doit référencer une question DU rôle
  // (la sécurité d'exécution reste garantie par le moteur à l'appel).
  const valider = (s: SuggestionDef): SuggestionDef | null => {
    const q = questionParId(s.questionId);
    if (!q || q.role !== ctx.role) return null;
    return {
      ...s,
      question: q.question,
      // 2.0 : chaque suggestion dynamique est datée, priorisée et traçable
      priorite: s.urgence ?? (s.raison ? 'BASSE' : undefined),
      date: s.date ?? dateIso,
      traceId: s.traceId ?? (s.raison ? `${s.questionId}:${empreinte(s.raison)}` : undefined),
      params: s.params ? Object.fromEntries(Object.entries(s.params).map(([k, v]) => [k, String(v).slice(0, 120)])) : undefined,
    };
  };
  const dyn = dynamiques.map(valider).filter((s): s is SuggestionDef => s !== null);

  return {
    faq,
    activites: dyn.filter((s) => s.groupe === 'ACTIVITES'),
    alertes: dyn.filter((s) => s.groupe === 'ALERTES'),
    rapports,
    priorisation: classerPriorisation(dyn, dateIso),
  };
}
