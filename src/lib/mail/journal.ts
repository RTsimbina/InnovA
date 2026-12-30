/**
 * mail/journal.ts — Journalisation des événements du cycle de vie des e-mails.
 * ────────────────────────────────────────────────────────────────────────────
 * Extrait de queue.ts (anciennement privé) pour être partagé sans cycle
 * d'imports avec le moteur de messagerie multi-serveurs (livraison.ts /
 * delivery.ts) : le journal est une dépendance FEUILLE (db uniquement).
 *
 * Best-effort par conception : une panne du journal ne doit JAMAIS
 * interrompre le pipeline d'envoi (l'état courant reste porté par
 * CourrielSortant.statut).
 */

import { db } from '../db';

export async function journaliserEvenement(
  courrielId: string,
  type: string,
  opts: { fournisseur?: string; message?: string } = {},
): Promise<void> {
  try {
    await db.courrielEvenement.create({
      data: {
        courrielId,
        type,
        fournisseur: opts.fournisseur ?? null,
        message: opts.message?.slice(0, 900) ?? null,
      },
      select: { id: true },
    });
  } catch {
    // Le journal est secondaire : on n'échoue jamais pour lui.
  }
}
