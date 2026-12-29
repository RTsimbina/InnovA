/**
 * Tests de src/lib/liaison-externe.ts — résolution de la société d'un compte
 * CONTACT_ENTREPRISE par e-mail, selon TROIS sources équivalentes :
 *   1. EntrepriseContact (contact déclaré, Sociétés → Contacts)
 *   2. Societe.emailContactPrincipal (contact principal — « Modifier la société »)
 *   3. Societe.email (e-mail général de la société, flux historique)
 * Le représentant saisi dans « Modifier la société » doit pouvoir obtenir un
 * accès portail SANS créer de fiche contact séparée.
 *
 * R2 — la résolution est CONTRÔLÉE : findMany + choix déterministe (fiche la
 * plus ancienne) ; un e-mail partagé par plusieurs fiches d'une même source
 * est TRACÉ (console.error actionnable) et EXPOSÉ aux appelants critiques
 * (statut AMBIGU — le login et la création de compte refusent). La fonction
 * historique délègue à la version contrôlée : comportement préservé (la
 * première source non vide gagne, la fiche la plus ancienne est renvoyée).
 *
 * ⚠️ Note de mocking : les sources 2 et 3 partagent le MÊME mock
 * (db.societe.findMany) — la distinction se fait par l'ORDRE des appels.
 * Entre deux phases du même test, mockReset() est obligatoire : il vide les
 * files mockResolvedValueOnce qui contamineNt sinon la phase suivante.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const dbMocks = vi.hoisted(() => ({
  contactFindMany: vi.fn(),
  societeFindMany: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  db: {
    entrepriseContact: { findMany: dbMocks.contactFindMany },
    societe: { findMany: dbMocks.societeFindMany },
  },
}));

import {
  resoudreLiaisonContactEntreprise,
  resoudreLiaisonContactEntrepriseAvecControle,
  liaisonContactEntrepriseExiste,
} from './liaison-externe';

beforeEach(() => {
  // resetAllMocks (et non clearAllMocks) : vide aussi les files
  // mockResolvedValueOnce qui sinon fuient entre les tests.
  vi.resetAllMocks();
  dbMocks.contactFindMany.mockResolvedValue([]);
  dbMocks.societeFindMany.mockResolvedValue([]);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('resoudreLiaisonContactEntreprise (historique — délégation à la version contrôlée)', () => {
  it('source CONTACT : le contact déclaré est prioritaire', async () => {
    dbMocks.contactFindMany.mockResolvedValue([
      { societeId: 'soc-1', createdAt: new Date('2020-01-01') },
    ]);

    const r = await resoudreLiaisonContactEntreprise('rep@societe.mg');

    expect(r).toEqual({ societeId: 'soc-1', source: 'CONTACT' });
    expect(dbMocks.societeFindMany).not.toHaveBeenCalled();
  });

  it('source SOCIETE_PRINCIPAL : e-mail du contact principal (Modifier la société)', async () => {
    dbMocks.societeFindMany
      .mockResolvedValueOnce([{ id: 'soc-2', createdAt: new Date() }])  // emailContactPrincipal
      .mockResolvedValueOnce([]);                                       // email général (non atteint)

    const r = await resoudreLiaisonContactEntreprise('principal@societe.mg');

    expect(r).toEqual({ societeId: 'soc-2', source: 'SOCIETE_PRINCIPAL' });
    expect(dbMocks.societeFindMany).toHaveBeenCalledTimes(1);
  });

  it('source SOCIETE_EMAIL : e-mail général de la société (flux historique)', async () => {
    dbMocks.societeFindMany
      .mockResolvedValueOnce([])                                        // emailContactPrincipal
      .mockResolvedValueOnce([{ id: 'soc-3', createdAt: new Date() }]); // email général

    const r = await resoudreLiaisonContactEntreprise('contact@societe.mg');

    expect(r).toEqual({ societeId: 'soc-3', source: 'SOCIETE_EMAIL' });
  });

  it('résilient : source « emailContactPrincipal » en erreur (migration 20260916120000 non déployée) → bascule sur Societe.email au lieu de planter', async () => {
    // Reproduction de l'incident de production du 16/09/2026 : le code
    // déployé avant la migration faisait lever « column does not exist »
    // dans login (auth.ts), le portail et la liste des utilisateurs.
    dbMocks.societeFindMany
      .mockRejectedValueOnce(new Error('column "emailContactPrincipal" does not exist'))
      .mockResolvedValueOnce([{ id: 'soc-3', createdAt: new Date() }]); // email général

    const r = await resoudreLiaisonContactEntreprise('principal@societe.mg');

    expect(r).toEqual({ societeId: 'soc-3', source: 'SOCIETE_EMAIL' });
    expect(dbMocks.societeFindMany).toHaveBeenCalledTimes(2);
  });

  it('null quand aucune source ne correspond (fail-closed)', async () => {
    const r = await resoudreLiaisonContactEntreprise('inconnu@ailleurs.mg');
    expect(r).toBeNull();
  });

  it('null sur e-mail vide/espaces', async () => {
    expect(await resoudreLiaisonContactEntreprise('')).toBeNull();
    expect(await resoudreLiaisonContactEntreprise('   ')).toBeNull();
    expect(dbMocks.contactFindMany).not.toHaveBeenCalled();
  });
});

describe('resoudreLiaisonContactEntrepriseAvecControle — garde d\'ambiguïté (R2)', () => {
  it('une seule fiche éligible par source → OK (CONTACT puis SOCIETE_PRINCIPAL puis SOCIETE_EMAIL)', async () => {
    // Phase 1 : source CONTACT (contact déclaré)
    dbMocks.contactFindMany.mockResolvedValue([
      { societeId: 'soc-1', createdAt: new Date('2020-01-01') },
    ]);
    expect(await resoudreLiaisonContactEntrepriseAvecControle('rep@societe.mg')).toEqual({
      statut: 'OK',
      societeId: 'soc-1',
      source: 'CONTACT',
    });

    // Phase 2 : source 1 vide, source 2 (contact principal) gagne.
    // mockReset() vide les files Once de la phase précédente — sinon le
    // résidu [] contamine la configuration ci-dessous.
    dbMocks.contactFindMany.mockReset();
    dbMocks.contactFindMany.mockResolvedValue([]);
    dbMocks.societeFindMany.mockReset();
    dbMocks.societeFindMany.mockResolvedValue([]);
    dbMocks.societeFindMany.mockResolvedValueOnce([
      { id: 'soc-2', createdAt: new Date() },
    ]);
    expect(await resoudreLiaisonContactEntrepriseAvecControle('principal@societe.mg')).toEqual({
      statut: 'OK',
      societeId: 'soc-2',
      source: 'SOCIETE_PRINCIPAL',
    });

    // Phase 3 : sources 1 et 2 vides, source 3 (e-mail général) gagne.
    dbMocks.societeFindMany.mockReset();
    dbMocks.societeFindMany.mockResolvedValue([]);
    dbMocks.societeFindMany
      .mockResolvedValueOnce([])                                         // source 2 : vide
      .mockResolvedValueOnce([{ id: 'soc-3', createdAt: new Date() }]);  // source 3 : gagne
    expect(await resoudreLiaisonContactEntrepriseAvecControle('contact@societe.mg')).toEqual({
      statut: 'OK',
      societeId: 'soc-3',
      source: 'SOCIETE_EMAIL',
    });
  });

  it('contact orphelin (sans société) → passage à la source suivante', async () => {
    dbMocks.contactFindMany.mockResolvedValue([
      { societeId: null, createdAt: new Date('2020-01-01') },
    ]);
    const r = await resoudreLiaisonContactEntrepriseAvecControle('orphelin@societe.mg');
    expect(r).toEqual({ statut: 'AUCUNE' });
    expect(dbMocks.societeFindMany).toHaveBeenCalledTimes(2);
  });

  it('deux contacts éligibles → AMBIGU, choix déterministe (la plus ancienne) + trace serveur', async () => {
    dbMocks.contactFindMany.mockResolvedValue([
      { societeId: 'soc-1', createdAt: new Date('2020-01-01') },
      { societeId: 'soc-2', createdAt: new Date('2021-01-01') },
    ]);

    const r = await resoudreLiaisonContactEntrepriseAvecControle('rep@groupe.mg');

    expect(r).toEqual({ statut: 'AMBIGU', nbFiches: 2, societeId: 'soc-1', source: 'CONTACT' });
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('partagé par 2 contacts')
    );
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('REFUSÉE')
    );
    // La source ambigue gagne : la suite n'est pas explorée
    expect(dbMocks.societeFindMany).not.toHaveBeenCalled();
  });

  it('deux sociétés (contact principal) → AMBIGU + trace serveur', async () => {
    dbMocks.societeFindMany
      .mockResolvedValueOnce([
        { id: 'soc-2', createdAt: new Date('2020-01-01') },
        { id: 'soc-5', createdAt: new Date('2021-01-01') },
      ])
      .mockResolvedValueOnce([]);

    const r = await resoudreLiaisonContactEntrepriseAvecControle('principal@groupe.mg');

    expect(r).toEqual({
      statut: 'AMBIGU',
      nbFiches: 2,
      societeId: 'soc-2',
      source: 'SOCIETE_PRINCIPAL',
    });
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('contact principal')
    );
  });

  it('deux sociétés (e-mail général) → AMBIGU + trace serveur', async () => {
    dbMocks.societeFindMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { id: 'soc-3', createdAt: new Date('2020-01-01') },
        { id: 'soc-6', createdAt: new Date('2021-01-01') },
      ]);

    const r = await resoudreLiaisonContactEntrepriseAvecControle('contact@groupe.mg');

    expect(r).toEqual({
      statut: 'AMBIGU',
      nbFiches: 2,
      societeId: 'soc-3',
      source: 'SOCIETE_EMAIL',
    });
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('e-mail général')
    );
  });

  it('e-mail vide → AUCUNE, aucune requête base', async () => {
    const r = await resoudreLiaisonContactEntrepriseAvecControle('   ');
    expect(r).toEqual({ statut: 'AUCUNE' });
    expect(dbMocks.contactFindMany).not.toHaveBeenCalled();
  });
});

describe('liaisonContactEntrepriseExiste', () => {
  it('true dès qu\'une source correspond', async () => {
    dbMocks.contactFindMany.mockResolvedValue([
      { societeId: 'soc-1', createdAt: new Date() },
    ]);
    expect(await liaisonContactEntrepriseExiste('rep@societe.mg')).toBe(true);

    // Phase 2 : contact principal (files consommées proprement)
    dbMocks.contactFindMany.mockReset();
    dbMocks.contactFindMany.mockResolvedValue([]);
    dbMocks.societeFindMany.mockReset();
    dbMocks.societeFindMany.mockResolvedValue([]);
    dbMocks.societeFindMany.mockResolvedValueOnce([
      { id: 'soc-2', createdAt: new Date() },
    ]);
    expect(await liaisonContactEntrepriseExiste('principal@societe.mg')).toBe(true);
  });

  it('true aussi sur AMBIGU (la liaison existe — l\'appelant critique consulte le statut pour refuser)', async () => {
    dbMocks.contactFindMany.mockResolvedValue([
      { societeId: 'soc-1', createdAt: new Date('2020-01-01') },
      { societeId: 'soc-2', createdAt: new Date('2021-01-01') },
    ]);
    expect(await liaisonContactEntrepriseExiste('rep@groupe.mg')).toBe(true);
    expect(console.error).toHaveBeenCalled(); // l'ambiguïté est tracée
  });

  it('false sans aucune liaison', async () => {
    expect(await liaisonContactEntrepriseExiste('x@y.z')).toBe(false);
  });
});
