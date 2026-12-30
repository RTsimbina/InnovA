/**
 * mail/constantes.ts — Constantes et helpers de la file d'attente (feuille).
 * ────────────────────────────────────────────────────────────────────────────
 * Extraits de queue.ts pour ÉLIMINER le cycle d'imports queue ↔ delivery :
 * delivery.ts et queue.ts importent tous deux CE module (aucun import
 * réciproque). queue.ts réexporte ces éléments pour la compatibilité des
 * usages et des tests existants.
 */

// ─── Configuration retry ─────────────────────────────────────────────────────

/** Délais (secondes) avant la tentative n — backoff exponentiel + cap 6 h. */
export const DELAIS_RETRY_S = [60, 300, 1800, 7200, 21600];

export const STATUTS = {
  EN_ATTENTE: 'EN_ATTENTE',
  EN_COURS: 'EN_COURS',
  ENVOYE: 'ENVOYE',
  ECHEC: 'ECHEC',
  /** Remise ambiguë (architecture messagerie 30/12) : vérification humaine requise. */
  INCERTAIN: 'INCERTAIN',
  /** Bloqué (action administrateur ou contrôle automatique des messages bloqués). */
  BLOQUE: 'BLOQUE',
} as const;

/** Types d'événements journalisés dans CourrielEvenement (historique du cycle de vie). */
export const TYPES_EVENEMENT = {
  MISE_EN_FILE: 'MISE_EN_FILE', // admis par le service, inséré dans la file
  EN_COURS: 'EN_COURS',         // réclamé par un worker (claim atomique)
  ENVOYE: 'ENVOYE',             // remis au relais SMTP (Message-ID obtenu)
  RETRY: 'RETRY',               // erreur temporaire → nouvelle tentative programmée
  ECHEC: 'ECHEC',               // erreur permanente ou max de tentatives atteint
  RECUPERE: 'RECUPERE',         // orphelin EN_COURS remis EN_ATTENTE (crash worker)
  // ── Service de messagerie (30/12/2026) ────────────────────────────────
  BASCULE_SECOURS: 'BASCULE_SECOURS', // principal indisponible → tentative secours
  INCERTAIN: 'INCERTAIN',       // remise ambiguë — vérification humaine requise
  BLOQUE: 'BLOQUE',             // message bloqué
  DEBLOQUE: 'DEBLOQUE',         // remis en file par un administrateur
  VERIFIE_ENVOYE: 'VERIFIE_ENVOYE', // vérification humaine : marqué livré
  SANTE: 'SANTE',               // changement d'état de santé d'une infrastructure
} as const;

/**
 * Calcule la date de la prochaine tentative après l'échec n.
 * Retourne null si le nombre maximal de tentatives est dépassé (→ ECHEC).
 */
export function calculerProchaineTentative(tentativesApresEchec: number, maintenant = new Date()): Date | null {
  const index = tentativesApresEchec - 1; // après le 1er échec → DELAIS_RETRY_S[0]
  if (index < 0 || index >= DELAIS_RETRY_S.length) return null;
  return new Date(maintenant.getTime() + DELAIS_RETRY_S[index] * 1000);
}
