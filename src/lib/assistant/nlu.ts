import { questionsDuRole, questionParId } from './catalog';
import { connaissanceStatut, trouverBlocage } from './connaissances';
import type { ParamValeurs, RoleType } from './types';

// ─── NLU français déterministe de l'assistant conversationnel ────────────────
//
// Compréhension du langage naturel SANS modèle de langage : normalisation,
// détection d'intention par correspondance mots-clés ↔ questions du catalogue
// DU rôle (aucune question hors rôle ne peut être proposée), extraction de
// paramètres (statut, période, n° de dossier, année) et détection des demandes
// d'explication (statuts, délais, blocages).
//
// Règles de sécurité :
//   • le texte vient de guard.nettoyerEntree (jamais brut) ;
//   • l'intention produite ne peut viser qu'une question du rôle de
//     l'utilisateur — l'exécution re-vérifie tout côté serveur ;
//   • ambiguïté → QUESTIONS COMPLÉMENTAIRES (candidats formulés), jamais de
//     choix arbitraire ;
//   • suivi « et pour … ? » → reprise de la dernière intention du fil.

// ─── Normalisation ───────────────────────────────────────────────────────────

/** Minuscules + accents retirés (comparaisons robustes). */
export function normaliserTexte(texte: string): string {
  return texte
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[’']/g, ' ')
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function retirerPluriel(mot: string): string {
  if (mot.length > 3 && mot.endsWith('s')) return mot.slice(0, -1);
  return mot;
}

const MOTS_VIDES = new Set([
  'le', 'la', 'les', 'de', 'des', 'du', 'un', 'une', 'et', 'ou', 'pour', 'je',
  'vous', 'mon', 'ma', 'mes', 'vos', 'votre', 'est', 'sont', 'sur', 'dans',
  'au', 'aux', 'avec', 'que', 'qui', 'moi', 'nous', 'plus', 'tous', 'tout',
  'quelle', 'quels', 'quelles', 'quel', 'cette', 'ce', 'cet', 'dernier',
  'derniere', 'derniers', 'peux', 'veux', 'voudrais', 'aimerais', 'svp',
  'bonjour', 'merci', 'alors', 'donc', 'si', 'ne', 'pas', 'y', 'a', 'il',
  'elle', 'on', 'se', 'son', 'sa', 'ses', 'leur', 'leurs', 'faire', 'avoir',
  'etre', 'par', 'chez', 'vers', 'entre', 'apres', 'avant', 'ici',
]);

function motsSignificatifs(normalise: string): string[] {
  return normalise
    .split(' ')
    .filter((m) => m.length > 2 && !MOTS_VIDES.has(m))
    .map(retirerPluriel);
}

// ─── Extraction de paramètres ────────────────────────────────────────────────

const STATUTS_MOTS: { valeur: string; mots: string[] }[] = [
  { valeur: 'RECU', mots: ['recu', 'reception', 'receptionne', 'saisi'] },
  { valeur: 'EN_ANALYSE', mots: ['en analyse', 'analyse', 'analyse medicale', 'controle medical'] },
  { valeur: 'VALIDE', mots: ['valide', 'valides', 'valider'] },
  { valeur: 'EN_COMPTABILITE', mots: ['en comptabilite', 'comptabilite'] },
  { valeur: 'EN_PAIEMENT', mots: ['en paiement', 'paiement'] },
  { valeur: 'REJETE', mots: ['rejete', 'rejetes', 'refuse', 'refuses'] },
];

const PERIODES_MOTS: { preset: string; mots: string[] }[] = [
  { preset: 'AUJOURDHUI', mots: ['aujourd hui', 'du jour', 'jour'] },
  { preset: '7_DERNIERS_JOURS', mots: ['semaine', '7 jours', 'derniers jours'] },
  { preset: '30_DERNIERS_JOURS', mots: ['30 jours', '30 dernieres jours'] },
  { preset: '90_DERNIERS_JOURS', mots: ['90 jours', 'trimestre'] },
  { preset: 'CE_MOIS', mots: ['ce mois', 'mois en cours', 'ce mois ci'] },
  { preset: 'MOIS_DERNIER', mots: ['mois dernier', 'le mois passe'] },
  { preset: 'TRIMESTRE_COURANT', mots: ['trimestre en cours'] },
  { preset: 'ANNEE_COURANTE', mots: ['cette annee', 'annee en cours', 'annuel', 'annuelle'] },
  { preset: 'ANNEE_DERNIERE', mots: ['annee derniere', 'annee passee'] },
];

function extraireStatut(normalise: string): string | undefined {
  // Ordre : expressions composées d'abord (« en comptabilité » avant « comptabilité »)
  for (const s of STATUTS_MOTS) {
    if (s.mots.some((m) => normalise.includes(m))) return s.valeur;
  }
  return undefined;
}

function extrairePresetPeriode(normalise: string): string | undefined {
  for (const p of PERIODES_MOTS) {
    if (p.mots.some((m) => normalise.includes(m))) return p.preset;
  }
  return undefined;
}

/** Dates explicites « du 01/02/2026 au 28/02/2026 » (ou ISO) → PERSONNALISEE. */
function extrairePeriodePersonnalisee(texte: string): { du: string; au: string } | undefined {
  const iso = /\bdu\s+(\d{4}-\d{2}-\d{2})\s+au\s+(\d{4}-\d{2}-\d{2})\b/i.exec(texte);
  if (iso) return { du: iso[1], au: iso[2] };
  const fr = /\bdu\s+(\d{1,2})[/-](\d{1,2})[/-](\d{4})\s+au\s+(\d{1,2})[/-](\d{1,2})[/-](\d{4})\b/i.exec(texte);
  if (fr) {
    const p = (n: string) => n.padStart(2, '0');
    return {
      du: `${fr[3]}-${p(fr[2])}-${p(fr[1])}`,
      au: `${fr[6]}-${p(fr[5])}-${p(fr[4])}`,
    };
  }
  return undefined;
}

/** N° de dossier : « dossier 2026-0123 », « n° 4567 », « dossier #ABC123 ». */
function extraireDossier(texte: string): string | undefined {
  const m = /\bdossier\s*(n[°o]?|num(?:e|é)ro|#|:)?\s*([A-Za-z0-9][A-Za-z0-9/-]{3,19})\b/i.exec(texte);
  return m ? m[2].toUpperCase() : undefined;
}

/** Année seule : « en 2025 », « pour 2026 ». */
function extraireAnnee(normalise: string): string | undefined {
  const m = /\b(20\d{2})\b/.exec(normalise);
  return m ? m[1] : undefined;
}

// ─── Intention ───────────────────────────────────────────────────────────────

export type GenreIntention =
  | 'INTENTION'             // question du catalogue identifiable
  | 'CONNAISSANCE_STATUT'   // explication d'un statut / délai
  | 'CONNAISSANCE_BLOCAGE'  // explication d'un blocage courant
  | 'SUIVI'                 // suivi de l'intention précédente (« et pour … »)
  | 'AMBIGU'                // candidats multiples → questions complémentaires
  | 'INCONNU';              // rien de identifiable → proposer la FAQ

export interface IntentionDetectee {
  genre: GenreIntention;
  questionId?: string;
  params?: ParamValeurs;
  /** 0-1 : force de la correspondance (INTENTION) */
  confiance?: number;
  /** Candidats de clarification (AMBIGU) */
  candidats?: { questionId: string; question: string }[];
  statut?: string;
  blocageCle?: string;
}

/** Seuil minimal de correspondance pour exécuter une question directement. */
const SEUIL_INTENTION = 0.34;

interface QuestionPonderee {
  questionId: string;
  question: string;
  score: number;
}

function scorerQuestions(role: RoleType, normalise: string, contenu: string[]): QuestionPonderee[] {
  const ponderees: QuestionPonderee[] = [];
  for (const q of questionsDuRole(role)) {
    const jetons = new Set<string>();
    for (const mot of motsSignificatifs(normaliserTexte(q.question))) jetons.add(mot);
    for (const mot of q.id.toLowerCase().split('_')) if (mot.length > 2) jetons.add(retirerPluriel(mot));
    if (!jetons.size) continue;
    let correspondances = 0;
    for (const mot of contenu) if (jetons.has(mot)) correspondances++;
    const score = correspondances / Math.max(1, contenu.length);
    if (correspondances > 0) ponderees.push({ questionId: q.id, question: q.question, score });
  }
  return ponderees.sort((a, b) => b.score - a.score);
}

/**
 * Analyse un message utilisateur nettoyé pour le rôle connecté.
 * `precedent` = intention réellement exécutée au tour précédent du même fil.
 */
export function analyserMessage(
  texte: string,
  role: RoleType,
  precedent?: { questionId?: string; params?: ParamValeurs }
): IntentionDetectee {
  const normalise = normaliserTexte(texte);
  if (!normalise) return { genre: 'INCONNU' };

  // ── 1. Demandes d'explication (statuts, délais, blocages) ────────────────
  const demandeExplication = /(statut|signifie|veut dire|c est quoi|qu est ce que|combien de temps|delai|delais|bloqu|debloqu|pourquoi)/.test(normalise);
  if (demandeExplication) {
    for (const s of STATUTS_CONNU_LISTE) {
      if (normalise.includes(s.mot)) {
        return { genre: 'CONNAISSANCE_STATUT', statut: s.valeur };
      }
    }
    const blocage = trouverBlocage(normalise);
    if (blocage) return { genre: 'CONNAISSANCE_BLOCAGE', blocageCle: blocage.cle };
  }

  // ── 2. Suivi de conversation (« et pour le mois dernier ? ») ─────────────
  const debutSuivi = /^(et|puis|ensuite|pour|en|avec)\b/.test(normalise) && normalise.length <= 60;
  if (debutSuivi && precedent?.questionId) {
    const params: ParamValeurs = { ...(precedent.params ?? {}) };
    const statut = extraireStatut(normalise);
    if (statut) params.STATUT = statut;
    const personnalisee = extrairePeriodePersonnalisee(texte);
    if (personnalisee) params.PERIODE = `PERSONNALISEE|${personnalisee.du}|${personnalisee.au}`;
    else {
      const preset = extrairePresetPeriode(normalise);
      if (preset) params.PERIODE = preset;
    }
    const annee = extraireAnnee(normalise);
    if (annee) params.ANNEE = annee;
    return { genre: 'SUIVI', questionId: precedent.questionId, params, confiance: 1 };
  }

  // ── 3. Correspondance avec le catalogue du rôle ──────────────────────────
  // Une intention DIRECTE exige au moins 2 mots significatifs : un mot isolé
  // (ex. « dossiers ») est trop ambigu pour exécuter une question sans
  // demander de précision — il produit des candidats (questions complémentaires).
  const contenu = motsSignificatifs(normalise);
  const candidates = scorerQuestions(role, normalise, contenu);
  const meilleure = candidates[0];

  if (meilleure && meilleure.score >= SEUIL_INTENTION && contenu.length >= 2) {
    const question = questionParId(meilleure.questionId);
    if (!question) return { genre: 'INCONNU' };

    const params: ParamValeurs = {};
    const cles = new Set(question.params.map((p) => p.key));
    const statut = extraireStatut(normalise);
    if (statut && cles.has('STATUT')) params.STATUT = statut;
    const personnalisee = extrairePeriodePersonnalisee(texte);
    if (personnalisee && cles.has('PERIODE')) params.PERIODE = `PERSONNALISEE|${personnalisee.du}|${personnalisee.au}`;
    else {
      const preset = extrairePresetPeriode(normalise);
      if (preset && cles.has('PERIODE')) params.PERIODE = preset;
    }
    const dossier = extraireDossier(texte);
    if (dossier && cles.has('DOSSIER')) params.DOSSIER = dossier;
    const annee = extraireAnnee(normalise);
    if (annee && cles.has('ANNEE')) params.ANNEE = annee;

    return {
      genre: 'INTENTION',
      questionId: question.id,
      params,
      confiance: meilleure.score,
      candidats: candidates.slice(0, 3).map((c) => ({ questionId: c.questionId, question: c.question })),
    };
  }

  // ── 4. Ambigu ou inconnu ─────────────────────────────────────────────────
  if (candidates.length > 0) {
    return {
      genre: 'AMBIGU',
      confiance: meilleure?.score ?? 0,
      candidats: candidates.slice(0, 3).map((c) => ({ questionId: c.questionId, question: c.question })),
    };
  }
  return { genre: 'INCONNU' };
}

// Liste des statuts sous forme (mot-clé, valeur) —ordre : composés d'abord.
const STATUTS_CONNU_LISTE: { mot: string; valeur: string }[] = [
  { mot: 'en analyse', valeur: 'EN_ANALYSE' },
  { mot: 'analyse', valeur: 'EN_ANALYSE' },
  { mot: 'en comptabilite', valeur: 'EN_COMPTABILITE' },
  { mot: 'comptabilite', valeur: 'EN_COMPTABILITE' },
  { mot: 'en paiement', valeur: 'EN_PAIEMENT' },
  { mot: 'paiement', valeur: 'EN_PAIEMENT' },
  { mot: 'recu', valeur: 'RECU' },
  { mot: 'valide', valeur: 'VALIDE' },
  { mot: 'paye', valeur: 'PAYE' },
  { mot: 'rejete', valeur: 'REJETE' },
  { mot: 'refuse', valeur: 'REJETE' },
];

/** Utilité publique : la connaissance d'un statut pour le chat. */
export { connaissanceStatut };
