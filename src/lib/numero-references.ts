/**
 * Références principales des flux TP/RD — GÉNÉRÉES CÔTÉ SERVEUR (refonte
 * 2026-12 des formulaires de réception).
 * ─────────────────────────────────────────────────────────────────────────────
 * Spécification de refonte :
 *   TP §4 — « Numéro TP généré automatiquement. Préserver les règles
 *            existantes de génération des numéros. »
 *   RD §3 — « Génération automatique du numéro de demande selon les règles
 *            actuelles. »
 *
 * Règles ACTUELLES constatées à l'audit (src/lib/numero-dossier.ts) : la
 * numérotation des dossiers est générée DANS la transaction de création
 * (compteur `DOS-<année>-NNNNNN`) et l'unicité est arbitrée par la contrainte
 * UNIQUE `Dossier.numeroDossier` avec replay `avecRetryNumeroDossier`. Ces
 * règles sont PRÉSERVÉES : la référence du flux est construite en miroir de la
 * séquence du dossier (`TP-<année>-NNNNNN` / `RD-<année>-NNNNNN`) — chaque
 * création consomme exactement une séquence DOS arbitrée par la contrainte
 * UNIQUE, donc la référence hérite de cette unicité par construction, sans
 * nouvelle contrainte ni migration (aucun risque destructif).
 *
 * Les références externes fournies (imports Excel, saisies historiques)
 * restent acceptées telles quelles : la génération ne s'applique qu'aux
 * réceptions manuelles sans référence fournie.
 */

import type { Prisma } from '@prisma/client';

export type PrefixeReferenceFlux = 'TP' | 'RD';

/** Format canonique : <prefixe>-<année>-<séquence 6 chiffres> (miroir DOS-). */
export function formaterNumeroReferenceFlux(
  prefixe: PrefixeReferenceFlux,
  annee: number,
  sequence: number
): string {
  const seq = Math.max(1, Math.floor(sequence));
  return `${prefixe}-${annee}-${String(seq).padStart(6, '0')}`;
}

/** Colonne Dossier porteuse de la référence du flux. */
export function champReferenceFlux(prefixe: PrefixeReferenceFlux): 'numeroTP' | 'numeroDemande' {
  return prefixe === 'TP' ? 'numeroTP' : 'numeroDemande';
}

/**
 * Génère la référence principale du flux à partir de la séquence du numéro de
 * dossier courant. À appeler DANS la transaction de création, après la
 * génération du numéro de dossier (la séquence DOS est la source).
 *
 * Une collision résiduelle (référence externe historique portant le même
 * format) décale la séquence jusqu'à 5 essais ; au-delà, un suffixe d'horodatage
 * déterministe garantit l'unicité pratique sans jamais échouer.
 */
export async function genererNumeroReferenceFlux(
  tx: Pick<Prisma.TransactionClient, 'dossier'>,
  prefixe: PrefixeReferenceFlux,
  annee: number,
  sequenceDossier: number
): Promise<string> {
  const champ = champReferenceFlux(prefixe);
  const seqBase = Math.max(1, Math.floor(sequenceDossier));
  for (let essai = 0; essai < 5; essai++) {
    const candidat = formaterNumeroReferenceFlux(prefixe, annee, seqBase + essai);
    const existant = await tx.dossier.findFirst({
      where: { [champ]: candidat },
      select: { id: true },
    });
    if (!existant) return candidat;
  }
  // Résiduel improbable : référence externe historique au même format.
  return `${prefixe}-${annee}-${String(seqBase)}-${Date.now().toString(36)}`;
}
