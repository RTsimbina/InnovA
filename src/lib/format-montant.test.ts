/**
 * Tests du format monétaire Ariary — refonte TP/RD (spécification §4/§5 :
 * « montant en Ariary avec séparateur de milliers », « vérifier que le montant
 * est positif », « cohérence du montant et son format »).
 */
import { describe, it, expect } from 'vitest';
import {
  parseMontantSaisie,
  formatMontantAr,
  separerMilliers,
} from './format-montant';

describe('parseMontantSaisie — tolérance aux séparateurs de saisie', () => {
  it('parse les espaces de milliers et la virgule décimale FR', () => {
    expect(parseMontantSaisie('150 000')).toBe(150000);
    expect(parseMontantSaisie('150 000,50')).toBe(150000.5);
    expect(parseMontantSaisie('1 500 000')).toBe(1500000);
  });

  it('parse les espaces insécables (étroite U+202F et normale U+00A0)', () => {
    expect(parseMontantSaisie('150\u202f000')).toBe(150000);
    expect(parseMontantSaisie('150\u00a0000')).toBe(150000);
  });

  it('parse un point décimal et un entier simple', () => {
    expect(parseMontantSaisie('150000.5')).toBe(150000.5);
    expect(parseMontantSaisie('150000')).toBe(150000);
  });

  it('zéro et saisies invalides → null (jamais d\'exception)', () => {
    expect(parseMontantSaisie('0')).toBe(0);
    expect(parseMontantSaisie('')).toBeNull();
    expect(parseMontantSaisie(null)).toBeNull();
    expect(parseMontantSaisie('abc')).toBeNull();
    expect(parseMontantSaisie('12,3,4')).toBeNull();
    expect(parseMontantSaisie('-500')).toBeNull(); // saisie de montant négatif rejetée à la source
  });
});

describe('separerMilliers — séparateur FR', () => {
  it('sépare les groupes de trois chiffres', () => {
    expect(separerMilliers(150000)).toBe('150\u202f000');
    expect(separerMilliers(1500000)).toBe('1\u202f500\u202f000');
    expect(separerMilliers(999)).toBe('999');
  });

  it('gère les décimales et le négatif', () => {
    expect(separerMilliers(150000.5, 2)).toBe('150\u202f000,50');
    expect(separerMilliers(-25000)).toBe('-25\u202f000');
  });
});

describe('formatMontantAr — affichage canonique', () => {
  it('affiche « 150 000 Ar » sans décimales entières', () => {
    expect(formatMontantAr(150000)).toBe('150\u202f000 Ar');
  });

  it('affiche deux décimales si nécessaires', () => {
    expect(formatMontantAr(150000.5)).toBe('150\u202f000,50 Ar');
  });

  it('accepte les montants Prisma sérialisés en chaîne', () => {
    expect(formatMontantAr('150000')).toBe('150\u202f000 Ar');
  });

  it('valeurs indisponibles → « — » sans exception', () => {
    expect(formatMontantAr(null)).toBe('—');
    expect(formatMontantAr(undefined)).toBe('—');
    expect(formatMontantAr('')).toBe('—');
    expect(formatMontantAr('invalide')).toBe('—');
  });
});
