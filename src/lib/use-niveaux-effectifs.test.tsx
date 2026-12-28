// @vitest-environment jsdom
/**
 * Tests du hook useNiveauxEffectifs — la GARANTIE « chaque utilisateur suit
 * le niveau d'accès accordé par l'administrateur » côté interface :
 *   - chargement à l'authentification ;
 *   - revalidation à chaque changement de vue ;
 *   - revalidation au retour de visibilité de l'onglet ;
 *   - revalidation périodique (60 s) ;
 *   - 401 → session invalidée → callback de reconnexion ;
 *   - échec transitoire → niveaux précédents conservés ;
 *   - non authentifié → aucun appel.
 */
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useNiveauxEffectifs, chargerNiveauxApi, DELAI_REVALIDATION_MS, type OptionsNiveauxEffectifs } from './use-niveaux-effectifs';

const NIVEAUX_A = { dossiers: 'MODIFICATION', chat: 'CONSULTATION', journal: 'AUCUN' };
const NIVEAUX_B = { dossiers: 'AUCUN', chat: 'CONSULTATION', journal: 'AUCUN' };

function reponseFetch(statut: number, corps?: unknown) {
  return {
    ok: statut >= 200 && statut < 300,
    status: statut,
    json: async () => corps,
  } as Response;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('chargerNiveauxApi (fetcher pur)', () => {
  it('retourne niveaux + surcharges brutes sur 200', async () => {
    const SURCHARGES_A = { utilisateurs: 'CONSULTATION' } as const;
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      reponseFetch(200, { niveaux: NIVEAUX_A, surcharges: SURCHARGES_A })));
    await expect(chargerNiveauxApi()).resolves.toEqual({ niveaux: NIVEAUX_A, surcharges: SURCHARGES_A });
  });

  it('payload sans surcharges → dict vide (compatibilité serveur antérieur)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(reponseFetch(200, { niveaux: NIVEAUX_A })));
    await expect(chargerNiveauxApi()).resolves.toEqual({ niveaux: NIVEAUX_A, surcharges: {} });
  });

  it('retourne SESSION_PERIMEE sur 401 et null sur 503 (échec transitoire)', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(reponseFetch(401, { erreur: 'Session invalidée' }))
      .mockResolvedValueOnce(reponseFetch(503, {})));
    await expect(chargerNiveauxApi()).resolves.toBe('SESSION_PERIMEE');
    await expect(chargerNiveauxApi()).resolves.toBeNull();
  });

  it('interroge avec cache: no-store (jamais de réponse périmée)', async () => {
    const fetchMock = vi.fn().mockResolvedValue(reponseFetch(200, { niveaux: {} }));
    vi.stubGlobal('fetch', fetchMock);
    await chargerNiveauxApi();
    expect(fetchMock).toHaveBeenCalledWith('/api/permissions/mes-permissions', { cache: 'no-store' });
  });
});

describe('useNiveauxEffectifs — déclencheurs', () => {
  it('charge les niveaux dès l\u2019authentification avec une vue résolue', async () => {
    const fetchMock = vi.fn().mockResolvedValue(reponseFetch(200, {
      niveaux: NIVEAUX_A,
      surcharges: { utilisateurs: 'CONSULTATION' },
    }));
    vi.stubGlobal('fetch', fetchMock);

    const { result } = renderHook(() => useNiveauxEffectifs({ authentifie: true, vue: 'dossiers' }));
    await act(async () => {});
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.current.niveaux).toEqual(NIVEAUX_A);
    expect(result.current.surcharges).toEqual({ utilisateurs: 'CONSULTATION' });
  });

  it('charge AUSSI au montage sans ?vue= (URL canonique pas encore posée)', async () => {
    const fetchMock = vi.fn().mockResolvedValue(reponseFetch(200, { niveaux: NIVEAUX_A }));
    vi.stubGlobal('fetch', fetchMock);

    const { result } = renderHook(() => useNiveauxEffectifs({ authentifie: true }));
    await act(async () => {});
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.current.niveaux).toEqual(NIVEAUX_A);
  });

  it('échec du PREMIER chargement → {} (menus par rôle seul, jamais d\u2019écran bloquant)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('réseau')));
    const { result } = renderHook(() => useNiveauxEffectifs({ authentifie: true, vue: 'dossiers' }));
    await act(async () => {});
    expect(result.current.niveaux).toEqual({});
  });

  it('revalide à CHAQUE CHANGEMENT DE VUE (la navigation suit l\u2019admin)', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(reponseFetch(200, { niveaux: NIVEAUX_A }))
      .mockResolvedValue(reponseFetch(200, { niveaux: NIVEAUX_B }));
    vi.stubGlobal('fetch', fetchMock);

    const initial: OptionsNiveauxEffectifs = { authentifie: true, vue: 'dossiers' };
    const { result, rerender } = renderHook((props) => useNiveauxEffectifs(props), { initialProps: initial });
    await act(async () => {});
    expect(result.current.niveaux).toEqual(NIVEAUX_A);

    rerender({ ...initial, vue: 'chat' });
    await act(async () => {});
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.current.niveaux).toEqual(NIVEAUX_B);
  });

  it('ne charge rien sans authentification', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    renderHook(() => useNiveauxEffectifs({ authentifie: false, vue: 'dossiers' }));
    await act(async () => {});
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('401 → session invalidée : onSessionPerimee est appelée (reconnexion forcée)', async () => {
    const surPerimee = vi.fn();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(reponseFetch(401, { erreur: 'Session invalidée' })));
    renderHook(() => useNiveauxEffectifs({ authentifie: true, vue: 'dossiers', onSessionPerimee: surPerimee }));
    await act(async () => {});
    expect(surPerimee).toHaveBeenCalledTimes(1);
  });

  it('échec transitoire (500, réseau) : les niveaux précédents sont CONSERVÉS', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(reponseFetch(200, { niveaux: NIVEAUX_A }))
      .mockRejectedValueOnce(new Error('réseau'))
      .mockResolvedValueOnce(reponseFetch(500, {}));
    vi.stubGlobal('fetch', fetchMock);

    const initial: OptionsNiveauxEffectifs = { authentifie: true, vue: 'dossiers' };
    const { result, rerender } = renderHook((props) => useNiveauxEffectifs(props), { initialProps: initial });
    await act(async () => {});
    expect(result.current.niveaux).toEqual(NIVEAUX_A);

    rerender({ ...initial, vue: 'chat' });
    await act(async () => {});
    expect(result.current.niveaux).toEqual(NIVEAUX_A); // conservés

    rerender({ ...initial, vue: 'journal' });
    await act(async () => {});
    expect(result.current.niveaux).toEqual(NIVEAUX_A); // encore conservés
  });

  it('revalide au RETOUR DE VISIBILITÉ de l\u2019onglet', async () => {
    const fetchMock = vi.fn().mockResolvedValue(reponseFetch(200, { niveaux: NIVEAUX_A }));
    vi.stubGlobal('fetch', fetchMock);
    renderHook(() => useNiveauxEffectifs({ authentifie: true, vue: 'dossiers' }));
    await act(async () => {});
    expect(fetchMock).toHaveBeenCalledTimes(1);

    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it(`revalide périodiquement toutes les ${DELAI_REVALIDATION_MS / 1000} s (filet de sécurité)`, async () => {
    const fetchMock = vi.fn().mockResolvedValue(reponseFetch(200, { niveaux: NIVEAUX_A }));
    vi.stubGlobal('fetch', fetchMock);
    renderHook(() => useNiveauxEffectifs({ authentifie: true, vue: 'dossiers' }));
    await act(async () => {});
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await act(async () => { await vi.advanceTimersByTimeAsync(DELAI_REVALIDATION_MS); });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(DELAI_REVALIDATION_MS); });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('rafraichir() permet une revalidation manuelle', async () => {
    const fetchMock = vi.fn().mockResolvedValue(reponseFetch(200, { niveaux: NIVEAUX_A }));
    vi.stubGlobal('fetch', fetchMock);
    const { result } = renderHook(() => useNiveauxEffectifs({ authentifie: true, vue: 'dossiers' }));
    await act(async () => {});
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await act(async () => { result.current.rafraichir(); await vi.advanceTimersByTimeAsync(0); });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
