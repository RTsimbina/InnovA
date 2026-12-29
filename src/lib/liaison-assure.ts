// ─── Liaison des comptes externes PORTAIL_CLIENT ────────────────────────────
// Un assuré connecté au Portail Client est rattaché à SA fiche Assuré par
// e-mail — le même principe que les deux autres rôles externes
// (CONTACT_ENTREPRISE → contact / e-mail société via liaison-externe.ts,
// PRESTATAIRE → fiche Prestataire via liaison-prestataire.ts). Le champ
// `email` de la fiche Assuré sert d'identifiant de liaison.
//
// CHAÎNE DE CONFIANCE : la résolution se fait UNIQUEMENT côté serveur
// (login src/lib/auth.ts ; le JWT fige assureId/societeId pour la session) —
// jamais depuis un paramètre fourni par le navigateur.
//
// GARDE D'AMBIGUÏTÉ (R2 — miroir liaison-prestataire) : l'ancienne résolution
// (findFirst sans tri) prenait une fiche ARBITRAIRE lorsque plusieurs fiches
// Assuré partageaient le même e-mail (doublon de saisie, fusion de famille) —
// la liaison devenait imprévisible. La résolution reste DÉTERMINISTE (fiche
// la plus ancienne, comportement historique préservé) mais elle est TRACÉE
// (console.error actionnable) et EXPOSÉE aux appelants critiques : le login
// ne lie PLUS le compte (403 au portail) et la création de compte refuse
// (409) tant que l'ambiguïté n'est pas corrigée — jamais de service de
// données d'une fiche imprévisible.

import { db } from './db';

export type LiaisonAssure =
  | { assureId: string; societeId: string | null; source: 'ASSURE_EMAIL' }
  | null;

/** Résolution contrôlée : résultat déterministe + détection d'ambiguïté. */
export type LiaisonAssureControlee =
  | { statut: 'OK'; assureId: string; societeId: string | null }
  | { statut: 'AMBIGU'; nbFiches: number; assureId: string; societeId: string | null }
  | { statut: 'AUCUNE' };

/** Correspondance d'e-mail insensible à la casse (les e-mails sont trimés). */
const parEmail = (email: string) => ({ equals: email, mode: 'insensitive' as const });

/**
 * Résolution contrôlée de la fiche Assuré d'un compte PORTAIL_CLIENT par
 * e-mail :
 *   - AUCUNE  — aucune fiche ne porte cet e-mail ;
 *   - OK      — résolution déterministe (fiche la plus ancienne) ;
 *   - AMBIGU  — plusieurs fiches partagent l'e-mail : le résultat porte
 *               quand même le choix déterministe (la plus ancienne, comme
 *               l'historique) MAIS les appelants critiques (login, portail,
 *               création de compte) doivent REFUSER plutôt que de servir
 *               une fiche potentiellement inattendue.
 * Toute ambiguïté est tracée côté serveur (console.error actionnable) pour
 * l'exploitation — sans jamais révéler d'information à l'utilisateur final.
 */
export async function resoudreLiaisonAssureAvecControle(
  email: string
): Promise<LiaisonAssureControlee> {
  const emailProper = email.trim();
  if (!emailProper) return { statut: 'AUCUNE' };

  const fiches = await db.assure.findMany({
    where: { email: parEmail(emailProper) },
    select: { id: true, societeId: true, createdAt: true },
    orderBy: { createdAt: 'asc' },
  });

  if (fiches.length === 0) return { statut: 'AUCUNE' };

  if (fiches.length > 1) {
    console.error(
      `[LIAISON ASSURE] E-mail « ${emailProper} » partagé par ${fiches.length} fiches ` +
      `Assuré — liaison REFUSÉE par le login et la création de comptes (fail-closed, ` +
      `jamais de service d'une fiche imprévisible). Corriger les e-mails des assurés ` +
      `concernés (gestion des assurés) ou utiliser un e-mail distinct par assuré.`
    );
    return {
      statut: 'AMBIGU',
      nbFiches: fiches.length,
      assureId: fiches[0].id,
      societeId: fiches[0].societeId ?? null,
    };
  }

  return {
    statut: 'OK',
    assureId: fiches[0].id,
    societeId: fiches[0].societeId ?? null,
  };
}

/**
 * Résolution historique (comportement inchangé : fiche la plus ancienne,
 * null si aucune). Délègue à la version contrôlée — l'ambiguïté est tracée
 * côté serveur pour tous les appelants.
 */
export async function resoudreLiaisonAssure(email: string): Promise<LiaisonAssure> {
  const controlee = await resoudreLiaisonAssureAvecControle(email);
  if (controlee.statut === 'OK' || controlee.statut === 'AMBIGU') {
    return {
      assureId: controlee.assureId,
      societeId: controlee.societeId,
      source: 'ASSURE_EMAIL',
    };
  }
  return null;
}

/** La liaison existe-t-elle pour cet e-mail (fiche Assuré) ? */
export async function liaisonAssureExiste(email: string): Promise<boolean> {
  return (await resoudreLiaisonAssure(email)) !== null;
}
