// @vitest-environment jsdom
/**
 * Tests du hook useDossierDetail — traitement des ÉCHECS de chargement
 * (régression de l'incident du 30/12/2026 : le toast « Dossier introuvable »
 * s'affichait pour TOUT échec non-OK, y compris les 500 serveurs, ce qui a
 * masqué une panne de production — migration non appliquée).
 *
 * Comportement attendu :
 *   - 200                → dossier chargé, aucun toast, pas de fermeture ;
 *   - 404                → toast « Dossier introuvable » + fermeture ;
 *   - 500 avec {erreur}  → toast portant le message RÉEL du serveur + fermeture ;
 *   - 500 sans corps JSON→ « Erreur 500 … » (jamais « Dossier introuvable ») ;
 *   - panne réseau       → « Erreur de chargement » (jamais « Dossier introuvable »).
 */
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { toast } from 'sonner';
import { useDossierDetail } from './use-dossier-detail';

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

const DOSSIER_OK = { id: 'd1', numeroDossier: 'DOS-2026-000001', statut: 'RECU' };

function reponseJson(statut: number, corps: unknown): Response {
  return new Response(JSON.stringify(corps), {
    status: statut,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** Monte le hook et attend la fin du premier fetch. */
function monter(dossierId = 'd1') {
  return renderHook(() => useDossierDetail({ dossierId, onClose: vi.fn() }));
}

describe('useDossierDetail — chargement réussi (200)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('charge le dossier sans toast ni fermeture', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(reponseJson(200, DOSSIER_OK));
    const onClose = vi.fn();
    const { result } = renderHook(() => useDossierDetail({ dossierId: 'd1', onClose }));

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.dossier).toEqual(DOSSIER_OK);
    expect(toast.error).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    fetchMock.mockRestore();
  });
});

describe('useDossierDetail — échecs (régression incident 30/12/2026)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('404 : toast « Dossier introuvable » + fermeture', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      reponseJson(404, { erreur: 'Dossier introuvable' }),
    );
    const onClose = vi.fn();
    renderHook(() => useDossierDetail({ dossierId: 'd1', onClose }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(toast.error).toHaveBeenCalledTimes(1);
    const [titre, options] = vi.mocked(toast.error).mock.calls[0];
    expect(String(titre)).toBe('Dossier introuvable');
    expect(options?.description).toBeTruthy();
    fetchMock.mockRestore();
  });

  it('500 avec message serveur : affiche le message RÉEL, jamais « Dossier introuvable »', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      reponseJson(500, { erreur: 'Erreur lors du chargement du dossier.' }),
    );
    const onClose = vi.fn();
    renderHook(() => useDossierDetail({ dossierId: 'd1', onClose }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const [titre, options] = vi.mocked(toast.error).mock.calls[0];
    expect(String(titre)).toBe('Erreur');
    expect(options?.description).toBe('Erreur lors du chargement du dossier.');
    fetchMock.mockRestore();
  });

  it('500 sans corps JSON : libellé générique avec le statut, jamais « Dossier introuvable »', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      reponseJson(500, null),
    );
    const onClose = vi.fn();
    renderHook(() => useDossierDetail({ dossierId: 'd1', onClose }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const [, options] = vi.mocked(toast.error).mock.calls[0];
    expect(String(options?.description)).toMatch(/500/);
    expect(String(options?.description)).not.toBe('Dossier introuvable');
    fetchMock.mockRestore();
  });

  it('panne réseau : « Erreur de chargement », jamais « Dossier introuvable »', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('fetch failed'));
    const onClose = vi.fn();
    renderHook(() => useDossierDetail({ dossierId: 'd1', onClose }));

    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(onClose).not.toHaveBeenCalled();
    const [, options] = vi.mocked(toast.error).mock.calls[0];
    expect(String(options?.description)).toBe('Erreur de chargement');
    fetchMock.mockRestore();
  });
});
