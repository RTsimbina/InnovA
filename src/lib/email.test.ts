/**
 * Tests de l'adaptateur de compatibilité src/lib/email.ts (30/12/2026).
 * ────────────────────────────────────────────────────────────────────────
 * Depuis le remplacement du service legacy, ce module n'expose plus que :
 *   - smtpEstConfigureAsync() — au moins un serveur administré actif ;
 *   - getEmailRapportDestinataire() — 1er destinataire d'administration
 *     (ConfigurationMessagerie), repli EMAIL_RAPPORT_DESTINATAIRE.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  resoudreCheminActif: vi.fn(),
  obtenirConfiguration: vi.fn(),
  lireDestinatairesAdministration: vi.fn((valeur: string): string[] => {
    try {
      const parsed = JSON.parse(valeur);
      return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string') : [];
    } catch {
      return [];
    }
  }),
}));

vi.mock('./messagerie/configuration', () => ({
  resoudreCheminActif: mocks.resoudreCheminActif,
  obtenirConfiguration: mocks.obtenirConfiguration,
  lireDestinatairesAdministration: mocks.lireDestinatairesAdministration,
}));

import { smtpEstConfigureAsync, getEmailRapportDestinataire } from './email';

const ENV_ORIGINAL = process.env.EMAIL_RAPPORT_DESTINATAIRE;

beforeEach(() => {
  mocks.resoudreCheminActif.mockReset();
  mocks.obtenirConfiguration.mockReset();
  delete process.env.EMAIL_RAPPORT_DESTINATAIRE;
});

afterEach(() => {
  if (ENV_ORIGINAL === undefined) delete process.env.EMAIL_RAPPORT_DESTINATAIRE;
  else process.env.EMAIL_RAPPORT_DESTINATAIRE = ENV_ORIGINAL;
  vi.restoreAllMocks();
});

describe('smtpEstConfigureAsync — serveur administré actif requis', () => {
  it('vrai si le chemin de livraison contient au moins un serveur', async () => {
    mocks.resoudreCheminActif.mockResolvedValue({ mode: 'POSTFIX', chemin: [{ id: 'srv-1' }] });
    await expect(smtpEstConfigureAsync()).resolves.toBe(true);
  });

  it('faux si aucun serveur administré actif (chemin vide)', async () => {
    mocks.resoudreCheminActif.mockResolvedValue({ mode: 'PRINCIPAL_SECOURS', chemin: [] });
    await expect(smtpEstConfigureAsync()).resolves.toBe(false);
  });

  it('faux si la configuration est illisible (DB indisponible)', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.resoudreCheminActif.mockRejectedValue(new Error('DB down'));
    await expect(smtpEstConfigureAsync()).resolves.toBe(false);
    expect(spy).toHaveBeenCalledWith('[EMAIL] Configuration de messagerie illisible :', 'DB down');
  });
});

describe('getEmailRapportDestinataire — destinataires d\'administration', () => {
  it('premier destinataire d\'administration de la configuration de messagerie', async () => {
    mocks.obtenirConfiguration.mockResolvedValue({
      destinatairesAdministration: '["admin@innovapp.mg","dg@innovapp.mg"]',
    });
    await expect(getEmailRapportDestinataire()).resolves.toBe('admin@innovapp.mg');
  });

  it('repli EMAIL_RAPPORT_DESTINATAIRE si la liste est vide', async () => {
    mocks.obtenirConfiguration.mockResolvedValue({ destinatairesAdministration: '[]' });
    process.env.EMAIL_RAPPORT_DESTINATAIRE = 'secours@innovapp.mg';
    await expect(getEmailRapportDestinataire()).resolves.toBe('secours@innovapp.mg');
  });

  it('repli env si la configuration est indisponible', async () => {
    mocks.obtenirConfiguration.mockRejectedValue(new Error('DB down'));
    process.env.EMAIL_RAPPORT_DESTINATAIRE = 'secours@innovapp.mg';
    await expect(getEmailRapportDestinataire()).resolves.toBe('secours@innovapp.mg');
  });

  it('null sans configuration ni variable d\'environnement', async () => {
    mocks.obtenirConfiguration.mockResolvedValue({ destinatairesAdministration: '[]' });
    await expect(getEmailRapportDestinataire()).resolves.toBeNull();
  });
});
