/**
 * Tests de la génération des références de flux TP/RD (refonte 2026-12).
 *
 * Règle de la spécification : « Numéro TP généré automatiquement. Préserver
 * les règles existantes de génération des numéros. » — la référence est un
 * MIROIR de la séquence DOS-<année>-NNNNNN (même arbitrage par contrainte
 * UNIQUE, aucune nouvelle contrainte ni migration).
 */
import { describe, it, expect, vi } from 'vitest';
import {
  formaterNumeroReferenceFlux,
  champReferenceFlux,
  genererNumeroReferenceFlux,
} from './numero-references';

function txMock(config: { pris?: boolean } = {}) {
  const findFirst = vi.fn().mockResolvedValue(null);
  if (config.pris) {
    // Une seule collision historique : le 1er candidat est pris, les suivants libres.
    findFirst.mockResolvedValueOnce({ id: 'd-existant' });
  }
  return { dossier: { findFirst } } as unknown as Parameters<typeof genererNumeroReferenceFlux>[0];
}

describe('formaterNumeroReferenceFlux — format miroir de la numérotation DOS', () => {
  it('TP-<année>-<séquence 6 chiffres>', () => {
    expect(formaterNumeroReferenceFlux('TP', 2026, 42)).toBe('TP-2026-000042');
  });

  it('RD-<année>-<séquence 6 chiffres>', () => {
    expect(formaterNumeroReferenceFlux('RD', 2026, 1)).toBe('RD-2026-000001');
  });

  it('borne la séquence à 1 minimum', () => {
    expect(formaterNumeroReferenceFlux('TP', 2026, 0)).toBe('TP-2026-000001');
  });
});

describe('champReferenceFlux — colonne Dossier porteuse', () => {
  it('TP → numeroTP, RD → numeroDemande', () => {
    expect(champReferenceFlux('TP')).toBe('numeroTP');
    expect(champReferenceFlux('RD')).toBe('numeroDemande');
  });
});

describe('genererNumeroReferenceFlux — génération dans la transaction', () => {
  it('génère le miroir de la séquence du dossier quand la référence est libre', async () => {
    const tx = txMock();
    await expect(genererNumeroReferenceFlux(tx, 'TP', 2026, 47)).resolves.toBe('TP-2026-000047');
  });

  it('décale la séquence si une référence historique porte déjà le candidat', async () => {
    const tx = txMock({ pris: true });
    await expect(genererNumeroReferenceFlux(tx, 'RD', 2026, 42)).resolves.toBe('RD-2026-000043');
  });

  it('interroge toujours le champ correspondant au flux', async () => {
    const tx = txMock();
    await genererNumeroReferenceFlux(tx, 'TP', 2026, 10);
    expect(tx.dossier.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { numeroTP: 'TP-2026-000010' } })
    );
  });
});
