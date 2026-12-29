/**
 * Tests de la liaison e-mail → fiche Assuré (résolution contrôlée, R2).
 *
 * Miroir de liaison-prestataire.test.ts : la résolution déterministe (fiche
 * la plus ancienne) est le comportement historique — elle est PRÉSERVÉE. La
 * consolidation ajoute la détection d'ambiguïté : un e-mail partagé par
 * plusieurs fiches Assuré (doublon de saisie, fusion de famille) est TRACÉ
 * côté serveur et EXPOSÉ aux appelants critiques — le login ne lie plus
 * (403 au portail) et la création de compte refuse (409) tant que
 * l'ambiguïté n'est pas corrigée — jamais de service d'une fiche imprévisible.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const dbMocks = vi.hoisted(() => ({ assureFindMany: vi.fn() }));

vi.mock('@/lib/db', () => ({
  db: {
    assure: { findMany: dbMocks.assureFindMany },
  },
}));

import {
  resoudreLiaisonAssure,
  resoudreLiaisonAssureAvecControle,
  liaisonAssureExiste,
} from './liaison-assure';

const EMAIL = 'client@exemple.com';

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('resoudreLiaisonAssureAvecControle', () => {
  it('e-mail vide → AUCUNE, aucune requête base', async () => {
    const resultat = await resoudreLiaisonAssureAvecControle('   ');
    expect(resultat).toEqual({ statut: 'AUCUNE' });
    expect(dbMocks.assureFindMany).not.toHaveBeenCalled();
  });

  it('aucune fiche → AUCUNE', async () => {
    dbMocks.assureFindMany.mockResolvedValue([]);
    expect(await resoudreLiaisonAssureAvecControle(EMAIL)).toEqual({ statut: 'AUCUNE' });
  });

  it('une seule fiche → OK avec son identifiant (résolution déterministe)', async () => {
    dbMocks.assureFindMany.mockResolvedValue([
      { id: 'a1', societeId: 'soc-1', createdAt: new Date('2020-01-01') },
    ]);
    const resultat = await resoudreLiaisonAssureAvecControle(EMAIL);
    expect(resultat).toEqual({ statut: 'OK', assureId: 'a1', societeId: 'soc-1' });
    // La correspondance est insensible à la casse (e-mail trimé transmis)
    expect(dbMocks.assureFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { email: { equals: EMAIL, mode: 'insensitive' } },
      })
    );
  });

  it('deux fiches → AMBIGU, choix déterministe conservé (la plus ancienne) + trace serveur', async () => {
    dbMocks.assureFindMany.mockResolvedValue([
      { id: 'a-ancien', societeId: 'soc-1', createdAt: new Date('2020-01-01') },
      { id: 'a-recent', societeId: null, createdAt: new Date('2021-01-01') },
    ]);
    const resultat = await resoudreLiaisonAssureAvecControle(EMAIL);
    expect(resultat).toEqual({
      statut: 'AMBIGU',
      nbFiches: 2,
      assureId: 'a-ancien',
      societeId: 'soc-1',
    });
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('partagé par 2 fiches')
    );
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('REFUSÉE')
    );
  });
});

describe('resoudreLiaisonAssure (délégation historique)', () => {
  it('OK → { assureId, societeId, source ASSURE_EMAIL }', async () => {
    dbMocks.assureFindMany.mockResolvedValue([
      { id: 'a1', societeId: 'soc-1', createdAt: new Date() },
    ]);
    expect(await resoudreLiaisonAssure(EMAIL)).toEqual({
      assureId: 'a1',
      societeId: 'soc-1',
      source: 'ASSURE_EMAIL',
    });
  });

  it('AUCUNE → null ; AMBIGU → la plus ancienne (comportement historique inchangé)', async () => {
    dbMocks.assureFindMany.mockResolvedValue([]);
    expect(await resoudreLiaisonAssure(EMAIL)).toBeNull();

    dbMocks.assureFindMany.mockResolvedValue([
      { id: 'a-ancien', societeId: null, createdAt: new Date('2020-01-01') },
      { id: 'a-recent', societeId: null, createdAt: new Date('2021-01-01') },
    ]);
    // Historique préservé : la fiche la plus ancienne — les appelants critiques
    // (login, création de compte) consultent AMBIGU pour refuser au lieu de servir.
    expect(await resoudreLiaisonAssure(EMAIL)).toEqual({
      assureId: 'a-ancien',
      societeId: null,
      source: 'ASSURE_EMAIL',
    });
  });

  it('liaisonAssureExiste : true dès qu une fiche porte l e-mail', async () => {
    dbMocks.assureFindMany.mockResolvedValue([
      { id: 'a1', societeId: null, createdAt: new Date('2020-01-01') },
      { id: 'a2', societeId: null, createdAt: new Date('2021-01-01') },
    ]);
    expect(await liaisonAssureExiste(EMAIL)).toBe(true);
    expect(console.error).toHaveBeenCalled(); // l'ambiguïté est tracée
  });
});
