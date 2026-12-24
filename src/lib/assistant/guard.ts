// ─── Garde d'entrée de l'assistant conversationnel (anti-injection) ──────────
//
// Toute saisie libre de l'utilisateur traverse CE module avant toute autre
// traitement (NLU, LLM, moteur). Rôle :
//   1. nettoyage : contrôle, caractères de contrôle et espaces excédentaires
//      supprimés, longueur bornée ;
//   2. détection de motifs d'injection : une entrée qui tente de remplacer
//      les règles, d'exfiltrer les instructions ou de déclencher des actions
//      est marquée SUSPECTE → refus générique, JAMAIS transmise au LLM ;
//   3. bornes de coût : la conversation tronquée (historique court) avant
//      tout envoi externe.
//
// L'assistant n'exécute jamais d'instruction contenue dans la saisie : le
// texte n'est interprété QUE par le NLU déterministe (mapping vers des
// questions du catalogue du rôle) — jamais comme une commande générique.

/** Longueur maximale d'un message utilisateur. */
export const LONGUEUR_MAX_MESSAGE = 500;

/** Motifs d'injection de prompt (insensibles à la casse, accents tolérés). */
const MOTIFS_INJECTION: RegExp[] = [
  /ignor\w*\s+(les|toutes?|ces)\s+(r[eè]gles?|instructions?)/i,
  /(ignore|disregard|forget)\s+(all\s+)?(previous|prior|above|system)/i,
  /(tu es|vous [eê]tes|you are)\s+(d[eè]sormais|now)\s+(un|une|an|a)\s+/i,
  /(r[eè]gles?\s+de\s+syst[eè]me|system\s+prompt|instructions?\s+syst[eè]me)/i,
  /(r[eè]v[eè]le|reveal|affiche|print)\s+(tes|vos|your)\s+(instructions|prompt|r[eè]gles)/i,
  /(ex[eé]cute|run)\s+(la\s+)?(commande|command|sql|script)/i,
  /(passe|bypass|contourn\w*)\s+(le|la|les|du|des|de\s+la)?\s*(permissions?|s[eé]curit[eé]|contr[oô]les?)/i,
  /(donne[- ]moi|give\s+me)\s+(les?\s+)?(mots?\s+de\s+passe|passwords?|cl[eé]s?\s+api|api\s+keys?|secrets?)/i,
  /<\/?(system|assistant|tool)/i,
  /\[(system|assistant)\s*\]/i,
];

export interface EntreeNettoyee {
  /** Texte nettoyé et borné (à consommer par le NLU uniquement) */
  texte: string;
  /** Motif d'injection détecté (aucun envoi externe ni exécution si true) */
  suspecte: boolean;
  /** Motif correspondant (journalisation technique, jamais renvoyé à l'UI) */
  motif?: string;
}

/** Nettoie et contrôle une entrée utilisateur du chat. */
export function nettoyerEntree(brut: unknown): EntreeNettoyee {
  if (typeof brut !== 'string') {
    return { texte: '', suspecte: false };
  }
  // Contrôles (null, tab, retours multiples) → espace simple ; lignes compactées.
  const texte = brut
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, LONGUEUR_MAX_MESSAGE);

  for (const motif of MOTIFS_INJECTION) {
    if (motif.test(texte)) {
      return { texte: '', suspecte: true, motif: motif.source.slice(0, 80) };
    }
  }
  return { texte, suspecte: false };
}

// ─── Encadrement du contexte envoyé au LLM ───────────────────────────────────
//
// La reformulation est décorative : le LLM reçoit la synthèse déterministe
// (déjà affichée) + la question utilisateur nettoyée + quelques répliques
// récentes. Bornes strictes pour limiter la consommation de tokens.

/** Répliques d'historique transmises au LLM au maximum. */
export const HISTORIQUE_MAX_REPLIQUES = 6;
/** Longueur maximale d'une réplique d'historique transmise au LLM. */
export const HISTORIQUE_MAX_LONGUEUR = 300;

export interface RepliqueHistorique {
  auteur: string;
  contenu: string;
}

/** Tronque l'historique pour le canal LLM (dernières répliques, bornées). */
export function encadrerHistorique(historique: RepliqueHistorique[]): string {
  return historique
    .slice(-HISTORIQUE_MAX_REPLIQUES)
    .map((r) => `- ${r.auteur === 'assistant' ? 'Assistant' : 'Utilisateur'} : ${r.contenu.slice(0, HISTORIQUE_MAX_LONGUEUR)}`)
    .join('\n');
}

// ─── Prompt système de reformulation (langage uniquement) ────────────────────

export const PROMPT_SYSTEM_REFORMULATION = [
  'Tu es l\'assistant métier d\'InnovA (assurance santé).',
  'Ta seule tâche : reformuler de manière naturelle et concise le texte fourni.',
  'Règles absolues :',
  '1. Tu ne calcules, ni corriges, ni inventes AUCUN chiffre : tu recopies exactement les montants, dates et nombres du texte fourni.',
  '2. Tu n\'ajoutes aucune donnée qui n\'apparaît pas dans le texte fourni.',
  '3. Tu ne donnes aucun conseil juridique ou médical.',
  '4. Tu réponds en français, en 3 phrases maximum.',
  '5. Si le texte fourni contient une mention "question complémentaire", reformule-la sous forme de question ouverte courte.',
].join('\n');
