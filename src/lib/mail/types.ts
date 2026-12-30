/**
 * mail/types.ts — Types et classification du moteur de livraison (feuille).
 * ────────────────────────────────────────────────────────────────────────────
 * Extraits de delivery.ts pour ÉLIMINER le cycle d'imports delivery ↔
 * messagerie/livraison : les deux importent CE module (aucun import
 * réciproque). delivery.ts réexporte pour la compatibilité des usages.
 */

// ─── Types ───────────────────────────────────────────────────────────────────

export interface MessageLivraison {
  id: string;                       // id CourrielSortant (pour les logs)
  destinataires: { to: string[]; cc?: string[]; bcc?: string[] };
  sujet: string;
  texte?: string | null;
  html?: string | null;
  piecesJointes?: { nom: string; contenuBase64: string; contentType?: string }[] | null;
  fromPersonnalise?: string | null;
  replyTo?: string | null;
}

export interface ResultatLivraison {
  ok: boolean;
  /** Message-ID renvoyé par le relais SMTP (si envoi réussi) */
  messageId?: string;
  erreur?: string;
  /** true = défaillance transitoire → remettre en file et réessayer */
  temporaire?: boolean;
  /** true = remise AMBIGUE (connexion perdue pendant l'échange) : ni retry
   *  automatique ni bascule — vérification humaine requise (anti-doublon). */
  resultatAmbigu?: boolean;
  /** Nom du serveur utilisé (traçabilité multi-infrastructures) */
  serveur?: string;
  /** Id du ServeurSmtp utilisé (archivé sur CourrielSortant.serveurSmtpId) */
  serveurId?: string;
}

// ─── Classification des erreurs SMTP ─────────────────────────────────────────

/**
 * Codes SMTP 4xx = erreur temporaire (grislisting, surcharge…).
 * 552 = « dépassement de quota de stockage » → temporaire aussi (RFC 5321).
 */
const CODES_TEMPORAIRES = new Set(['421', '450', '451', '452', '454', '458', '459', '552']);

/** Ports SMTP usuels — à exclure pour ne pas les confondre avec des codes SMTP. */
const PORTS_SMTP = /\b(25|465|587|2525|2465|9465)\b/g;

/**
 * Détermine si une erreur d'envoi est temporaire (→ retry avec backoff) ou
 * permanente (→ abandon immédiat : retry inutile).
 *
 * Ordre des heuristiques (de la plus fiable à la plus large) :
 *   1. codes système Node / libellés réseau       → temporaire
 *   2. libellés d'échec définitif (auth, relay…)  → permanent
 *   3. code étendu X.Y.Z (5.1.1, 4.7.0…) — format
 *      normalisé émis par Gmail/M365/relais       → classe du 1er chiffre
 *   4. code SMTP simple 4xx/5xx (hors ports)      → classe du 1er chiffre
 *   5. par défaut : temporaire (retries bornés par maxTentatives)
 */
export function classerErreurSMTP(messageBrut: string): { temporaire: boolean } {
  let m = (messageBrut || '').toLowerCase();

  // 1. Codes système / réseau — transitoires
  const reseau = [
    'econnrefused', 'econnreset', 'etimedout', 'timeout', 'timed out',
    'eai_again', 'esocket', 'ehostunreach', 'enetunreach', 'econnaborted',
    'connection closed', 'connection ended', 'upstream', 'bad gateway',
    'greylist', 'graylist', 'deferred', 'temporar', 'try again', 'try later',
    'server busy', 'throttl', 'tls handshake', 'dns',
  ];
  if (reseau.some((k) => m.includes(k))) return { temporaire: true };

  // 2. Échecs définitifs — retenter ne changerait rien
  const permanent = [
    'auth', 'authentication', 'invalid login', 'username and password not accepted',
    'unknown user', 'no such user', 'user not found',
    'recipient rejected', 'address rejected', 'invalid recipient',
    'mailbox unavailable', 'mailbox not found', 'no such domain', 'domain not found',
    'host unknown', 'relay access denied', 'relay denied', 'not our customer',
    'blocked using', 'blacklist', 'policy',
  ];
  if (permanent.some((k) => m.includes(k))) return { temporaire: false };

  // 3. Code SMTP simple 3 chiffres (ports exclus pour éviter 587/465…)
  //    — prioritaire sur le code étendu : l'exception 552 (boîte pleine =
  //    temporaire) doit l'emporter sur son code étendu 5.2.2.
  m = m.replace(PORTS_SMTP, ' ');
  const matchCode = m.match(/\b([45]\d{2})\b/);
  if (matchCode) {
    const code = matchCode[1];
    if (code.startsWith('4')) return { temporaire: true };
    return { temporaire: CODES_TEMPORAIRES.has(code) };
  }

  // 4. Code étendu X.Y.Z sans code simple — le 1er chiffre donne la classe
  const matchEtendu = m.match(/\b([45])\.\d{1,3}\.\d{1,3}\b/);
  if (matchEtendu) return { temporaire: matchEtendu[1] === '4' };

  // 5. Par défaut : temporaire (le nombre de retries reste borné)
  return { temporaire: true };
}
