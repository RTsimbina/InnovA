/**
 * Format monétaire Ariary — source commune aux formulaires de réception
 * TP/RD (refonte 2026-12).
 *
 * Exigence de la spécification : « montant en Ariary avec format de séparateur
 * de milliers ; vérifier la cohérence du montant et son format ; vérifier que
 * le montant est positif ». Le parsing et le formatage sont des fonctions
 * PURES et testées — les formulaires n'implémentent jamais l'arithmétique
 * localement (une seule source de vérité pour saisie, affichage et payload).
 *
 * La base monétaire du système reste la VALORISATION NUMÉRIQUE en base
 * (Decimal(18,2)) ; ces helpers ne servent qu'à la couche de saisie/affichage.
 */

/** Sépare les milliers avec l'espace insécable étroite FR (150000 → 150 000). */
export function separerMilliers(nombre: number, decimales = 0): string {
  const fixe = Math.abs(nombre).toFixed(decimales);
  const [entiere, decimale] = fixe.split('.');
  const groupes = entiere.replace(/\B(?=(\d{3})+(?!\d))/g, '\u202f');
  const signe = nombre < 0 ? '-' : '';
  return decimale ? `${signe}${groupes},${decimale}` : `${signe}${groupes}`;
}

/**
 * Parse une saisie utilisateur en nombre — tolérant aux séparateurs :
 * espaces (y compris insécables), points et virgules décimales.
 * Renvoie null si la saisie n'est pas un nombre valide.
 * @example parseMontantSaisie('150 000,50') === 150000.5
 */
export function parseMontantSaisie(valeur: string | null | undefined): number | null {
  if (!valeur) return null;
  const nettoyee = valeur
    .replace(/[\u202f\u00a0\s']/g, '')
    .replace(',', '.')
    .trim();
  if (!nettoyee || !/^\d+(\.\d+)?$/.test(nettoyee)) return null;
  const nombre = Number.parseFloat(nettoyee);
  return Number.isFinite(nombre) ? nombre : null;
}

/**
 * Affichage canonique d'un montant en Ariary : « 150 000 Ar » (2 décimales
 * seulement si non entières). Valeurs nulles ou non numériques → « — »
 * (jamais d'exception : les montants Prisma peuvent être sérialisés en chaîne).
 */
export function formatMontantAr(montant: number | string | null | undefined): string {
  if (montant === null || montant === undefined || montant === '') return '—';
  const n = typeof montant === 'string' ? parseMontantSaisie(montant) : montant;
  if (n === null || !Number.isFinite(n)) return '—';
  const entier = Number.isInteger(n);
  return `${separerMilliers(n, entier ? 0 : 2)} Ar`;
}
