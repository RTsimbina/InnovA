/**
 * portail-client-scope.ts — Résolution du périmètre du portail client,
 * partagée par la route de consultation (/api/portail-client) et l'export
 * (/api/portail-client/export) pour garantir un périmètre et des filtres
 * IDENTIQUES (P2-02C : l'export respecte la même isolation que la lecture).
 *
 * Rappel d'architecture (cf. src/lib/data-isolation.ts) :
 *   - le JWT fige assureId/societeId pour toute la session (8 h) ;
 *   - si la liaison (e-mail assuré / contact d'entreprise) a été créée ou
 *     corrigée APRÈS la connexion, on re-résout DEPUIS LA BASE à partir de
 *     l'e-mail authentifié du token (jamais d'entrée client).
 *
 * R2 — la re-résolution passe par les résolutions CONTRÔLÉES
 * (liaison-assure.ts / liaison-externe.ts) : ambiguïté (e-mail partagé par
 * plusieurs fiches) → null, le portail refuse (403) au lieu de servir une
 * fiche imprévisible ; toute ambiguïté est tracée côté serveur.
 */

import { db } from './db';
import { resoudreLiaisonAssureAvecControle } from './liaison-assure';
import { resoudreLiaisonContactEntrepriseAvecControle } from './liaison-externe';

export async function resoudreAssureParEmail(email: string) {
  // Garde d'ambiguïté : AMBIGU → null (fail-closed) — jamais de service
  // d'une fiche imprévisible lors de la re-résolution de secours.
  const controlee = await resoudreLiaisonAssureAvecControle(email);
  if (controlee.statut === 'OK') {
    return { id: controlee.assureId, societeId: controlee.societeId };
  }
  return null;
}

export async function resoudreSocieteIdParEmailContact(email: string): Promise<string | null> {
  // Contact déclaré, e-mail du contact principal (« Modifier la société »)
  // ou e-mail général de la société — résolution CONTRÔLÉE (R2) : ambiguïté
  // → null (le portail refusera au lieu de servir une société imprévisible).
  const controlee = await resoudreLiaisonContactEntrepriseAvecControle(email);
  if (controlee.statut === 'OK') return controlee.societeId;
  return null;
}

export async function chargerAssure(id: string) {
  return db.assure.findUnique({
    where: { id },
    include: {
      societe: { select: { id: true, nom: true, adresse: true, telephone: true, email: true } },
    },
  });
}
