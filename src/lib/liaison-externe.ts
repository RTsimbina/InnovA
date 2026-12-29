// ─── Liaison des comptes externes CONTACT_ENTREPRISE ────────────────────────
// Un représentant de société cliente est rattaché à SA société par e-mail,
// selon TROIS sources équivalentes (dans l'ordre de priorité) :
//   1. EntrepriseContact — contact déclaré dans Sociétés → onglet Contacts ;
//   2. Societe.emailContactPrincipal — e-mail du contact principal saisi dans
//      « Modifier la société » (flux demandé par l'admin : « le Contact
//      Entreprise, c'est le contact principal et son e-mail ») ;
//   3. Societe.email — e-mail général de la société (flux historique).
// Avant ce module, seule la source 1 était reconnue : créer un compte
// CONTACT_ENTREPRISE avec l'e-mail du contact principal échouait (422 à la
// création, « Aucune société liée » au portail).
//
// GARDE D'AMBIGUÏTÉ (R2 — miroir liaison-prestataire) : chaque source est
// désormais également disponible en version CONTRÔLÉE (findMany + choix
// déterministe « fiche la plus ancienne ») : un e-mail partagé par plusieurs
// fiches D'UNE MÊME source est TRACÉ (console.error actionnable) et EXPOSÉ
// aux appelants critiques — le login et la création de compte REFUSENT au
// lieu de servir une société imprévisible. La fonction historique conserve
// son comportement (première correspondance déterministe) pour les appelants
// non critiques (re-résolution de secours du portail, seed, diagnostic).

import { db } from './db';

export type SourceLiaisonContact = 'CONTACT' | 'SOCIETE_PRINCIPAL' | 'SOCIETE_EMAIL';

export type LiaisonContact =
  | { societeId: string; source: SourceLiaisonContact }
  | null;

/** Résolution contrôlée : résultat déterministe + détection d'ambiguïté par source. */
export type LiaisonContactControlee =
  | { statut: 'OK'; societeId: string; source: SourceLiaisonContact }
  | { statut: 'AMBIGU'; nbFiches: number; societeId: string; source: SourceLiaisonContact }
  | { statut: 'AUCUNE' };

/** Correspondance d'e-mail insensible à la casse (les e-mails sont trimés). */
const parEmail = (email: string) => ({ equals: email, mode: 'insensitive' as const });

/**
 * Résolution CONTRÔLÉE de la société d'un compte CONTACT_ENTREPRISE par
 * e-mail : contact déclaré, puis e-mail du contact principal, puis e-mail
 * général de la société (ordre de priorité inchangé). Dans chaque source :
 *   - 1 fiche éligible → OK ;
 *   - plusieurs fiches → AMBIGU (choix déterministe conservé : la plus
 *     ancienne) + trace serveur actionnable ;
 *   - aucune fiche → passage à la source suivante.
 */
export async function resoudreLiaisonContactEntrepriseAvecControle(
  email: string
): Promise<LiaisonContactControlee> {
  const emailProper = email.trim();
  if (!emailProper) return { statut: 'AUCUNE' };

  // 1) Contact déclaré (prioritaire : liaison par représentant).
  //    Seuls les contacts réellement rattachés à une société sont éligibles
  //    (un contact orphelin passe à la source suivante, comme avant).
  const contacts = await db.entrepriseContact.findMany({
    where: { email: parEmail(emailProper) },
    select: { societeId: true, createdAt: true },
    orderBy: { createdAt: 'asc' },
  });
  const contactsEligibles = contacts.filter((c) => c.societeId);
  if (contactsEligibles.length === 1) {
    return {
      statut: 'OK',
      societeId: contactsEligibles[0].societeId,
      source: 'CONTACT',
    };
  }
  if (contactsEligibles.length > 1) {
    console.error(
      `[LIAISON CONTACT ENTREPRISE] E-mail « ${emailProper} » partagé par ` +
      `${contactsEligibles.length} contacts d'entreprise — liaison REFUSÉE par le login ` +
      `et la création de comptes (fail-closed). Corriger les contacts (Sociétés → ` +
      `Contacts) ou utiliser un e-mail distinct par contact.`
    );
    return {
      statut: 'AMBIGU',
      nbFiches: contactsEligibles.length,
      societeId: contactsEligibles[0].societeId,
      source: 'CONTACT',
    };
  }

  // 2) E-mail du contact principal (« Modifier la société »)
  // ⚠️ Résilient : si la colonne n'existe pas encore en base (code déployé
  // avant la migration Prisma 20260916120000), la requête lève une erreur SQL.
  // On ne la laisse PAS remonter — elle casserait le login, le portail et la
  // liste des utilisateurs — on passe simplement à la source 3.
  try {
    const societesPrincipal = await db.societe.findMany({
      where: { emailContactPrincipal: parEmail(emailProper) },
      select: { id: true, createdAt: true },
      orderBy: { createdAt: 'asc' },
    });
    if (societesPrincipal.length === 1) {
      return {
        statut: 'OK',
        societeId: societesPrincipal[0].id,
        source: 'SOCIETE_PRINCIPAL',
      };
    }
    if (societesPrincipal.length > 1) {
      console.error(
        `[LIAISON CONTACT ENTREPRISE] E-mail « ${emailProper} » partagé par ` +
        `${societesPrincipal.length} sociétés (contact principal) — liaison REFUSÉE par le ` +
        `login et la création de comptes (fail-closed). Corriger les e-mails dans ` +
        `« Modifier la société ».`
      );
      return {
        statut: 'AMBIGU',
        nbFiches: societesPrincipal.length,
        societeId: societesPrincipal[0].id,
        source: 'SOCIETE_PRINCIPAL',
      };
    }
  } catch (error) {
    console.warn(
      '[LIAISON] Source « emailContactPrincipal » indisponible ' +
      '(migration 20260916120000 déployée ?) — passage à la source « Societe.email » :',
      error instanceof Error ? error.message : error
    );
  }

  // 3) E-mail général de la société (flux historique)
  const societesParEmail = await db.societe.findMany({
    where: { email: parEmail(emailProper) },
    select: { id: true, createdAt: true },
    orderBy: { createdAt: 'asc' },
  });
  if (societesParEmail.length === 1) {
    return {
      statut: 'OK',
      societeId: societesParEmail[0].id,
      source: 'SOCIETE_EMAIL',
    };
  }
  if (societesParEmail.length > 1) {
    console.error(
      `[LIAISON CONTACT ENTREPRISE] E-mail « ${emailProper} » partagé par ` +
      `${societesParEmail.length} sociétés (e-mail général) — liaison REFUSÉE par le login ` +
      `et la création de comptes (fail-closed). Corriger les e-mails généraux des sociétés.`
    );
    return {
      statut: 'AMBIGU',
      nbFiches: societesParEmail.length,
      societeId: societesParEmail[0].id,
      source: 'SOCIETE_EMAIL',
    };
  }

  return { statut: 'AUCUNE' };
}

/**
 * Résolution historique : première correspondance déterministe (fiche la plus
 * ancienne de la première source non vide), null si aucune. Délègue à la
 * version contrôlée — l'ambiguïté est tracée côté serveur pour tous les
 * appelants (login compris).
 */
export async function resoudreLiaisonContactEntreprise(
  email: string
): Promise<LiaisonContact> {
  const controlee = await resoudreLiaisonContactEntrepriseAvecControle(email);
  if (controlee.statut === 'OK' || controlee.statut === 'AMBIGU') {
    return { societeId: controlee.societeId, source: controlee.source };
  }
  return null;
}

/** La liaison existe-t-elle pour cet e-mail (contact OU société) ? */
export async function liaisonContactEntrepriseExiste(
  email: string
): Promise<boolean> {
  return (await resoudreLiaisonContactEntreprise(email)) !== null;
}
