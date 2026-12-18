// @vitest-environment jsdom
/**
 * AUDIT REPORTING 2026-12 — fraîcheur des données de la vue Reporting :
 *   - bouton « Actualiser » + horodatage de la dernière actualisation réussie ;
 *   - échec de chargement signalé (badge), dernier état conservé (jamais
 *     remplacé silencieusement par du vide) ;
 *   - rechargement sans cache HTTP (cache: 'no-store') ;
 *   - filtre « Entreprise » du rapport mensuel réellement envoyé à l'API
 *     (mois + année + societeId).
 */
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import ReportingView from './reporting-view';
import { navigationEtat } from '@/test-support/navigation-reactive';
import { versDateISO } from '@/lib/periodes';

vi.mock('next/navigation', async () => {
  const { navigationReactive } = await import('@/test-support/navigation-reactive');
  return navigationReactive();
});

vi.mock('@/lib/periode-context', () => ({
  usePeriode: () => ({
    selection: { annee: 2026 },
    setSelection: vi.fn(),
    plage: null,
    libelle: 'Toutes les périodes',
    queryString: '',
  }),
}));

vi.mock('@/lib/use-url-state', () => ({
  useOngletUrl: () => {
    return useState('contrats');
  },
}));

const CONTRATS = [
  {
    id: 'c1', reference: 'CTR-001', budgetAnnuel: 10_000_000, budgetUtilise: 5_000_000,
    soldeDisponible: 5_000_000, tauxUtilisation: 50,
    dateDebut: '2026-01-01T00:00:00.000Z', dateFin: '2026-12-31T00:00:00.000Z',
    statut: 'ACTIF', societe: { id: 's1', nom: 'CNAPS' }, _count: { appelsDeFonds: 2 },
  },
];

const APPELS = [
  {
    id: 'a1', montant: 2_000_000, dateAppel: '2026-12-01', datePaiement: null,
    reference: null, statut: 'EN_ATTENTE', observations: null,
    contrat: { id: 'c1', reference: 'CTR-001', societe: { id: 's1', nom: 'CNAPS' } },
  },
];

let fetchMock: ReturnType<typeof vi.fn>;

function stubFetch(renvoiErreur = false) {
  fetchMock = vi.fn((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith('/api/contrats')) {
      return renvoiErreur
        ? Promise.reject(new Error('réseau indisponible'))
        : Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(CONTRATS) });
    }
    if (url.startsWith('/api/appels-fonds/parametrage')) {
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ societes: [] }) });
    }
    if (url.startsWith('/api/appels-fonds')) {
      return renvoiErreur
        ? Promise.reject(new Error('réseau indisponible'))
        : Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(APPELS) });
    }
    if (url.startsWith('/api/reporting/rapport')) {
      return Promise.resolve({ ok: true, status: 200, blob: () => Promise.resolve(new Blob(['%PDF'])) });
    }
    return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) });
  });
  vi.stubGlobal('fetch', fetchMock);
}

beforeEach(() => {
  stubFetch();
  vi.stubGlobal('URL.createObjectURL', vi.fn(() => 'blob:mock'));
  vi.stubGlobal('URL.revokeObjectURL', vi.fn());
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Vue Reporting — fraîcheur des données', () => {
  it('affiche le bouton Actualiser et l\u2019horodatage après chargement réussi', async () => {
    render(<ReportingView />);
    const bouton = screen.getByRole('button', { name: /Actualiser/ });
    expect(bouton).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText(/Dernière actualisation/)).toBeInTheDocument());
    expect(screen.getByText('CNAPS')).toBeInTheDocument();
    const appelsAvant = fetchMock.mock.calls.filter(([u]) => String(u).startsWith('/api/contrats')).length;
    fireEvent.click(bouton);
    await waitFor(() => {
      const appelsApres = fetchMock.mock.calls.filter(([u]) => String(u).startsWith('/api/contrats')).length;
      expect(appelsApres).toBeGreaterThan(appelsAvant);
    });
  });

  it('recharge sans cache HTTP (cache: no-store — jamais de données obsolètes)', async () => {
    render(<ReportingView />);
    await waitFor(() => expect(screen.getByText('CNAPS')).toBeInTheDocument());
    const options = fetchMock.mock.calls.filter(([u]) => String(u).startsWith('/api/contrats')).map((c) => c[1]);
    expect(options[0]).toMatchObject({ cache: 'no-store' });
  });

  it('échec de chargement : badge visible, dernier état conservé', async () => {
    render(<ReportingView />);
    await waitFor(() => expect(screen.getByText('CNAPS')).toBeInTheDocument());
    stubFetch(true); // les rechargements échouent désormais
    fireEvent.click(screen.getByRole('button', { name: /Actualiser/ }));
    await waitFor(() => expect(screen.getByText(/Échec du chargement/)).toBeInTheDocument());
    // Les tableaux gardent le dernier état connu (jamais remplacés par du vide)
    expect(screen.getByText('CNAPS')).toBeInTheDocument();
  });
});

describe('Vue Reporting — rapport mensuel harmonisé', () => {
  it('le téléchargement envoie mois, année ET entreprise sélectionnée', async () => {
    const user = userEvent.setup();
    render(<ReportingView />);
    await waitFor(() => expect(screen.getByText('CNAPS')).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: /Rapport Mensuel/ }));
    const select = screen.getByDisplayValue('Toutes les entreprises');
    await user.selectOptions(select, 's1');
    await user.click(screen.getByRole('button', { name: /Télécharger le rapport PDF/ }));

    await waitFor(() => {
      const appelRapport = fetchMock.mock.calls.find(([u]) => String(u).startsWith('/api/reporting/rapport'));
      expect(appelRapport).toBeTruthy();
      const url = String(appelRapport![0]);
      expect(url).toMatch(/^\/api\/reporting\/rapport\?mois=\d+&annee=2026&societeId=s1$/);
      expect(appelRapport![1]).toMatchObject({ cache: 'no-store' });
    });
  });
});

describe('Vue Reporting — société et période affichées', () => {
  it('la période active est affichée dans la barre de fraîcheur', async () => {
    render(<ReportingView />);
    await waitFor(() => expect(screen.getByText(/Période :/)).toBeInTheDocument());
    expect(screen.getByText('Toutes les périodes')).toBeInTheDocument();
  });
});

describe('Vue Reporting — annulation d\u2019un appel de fonds', () => {
  it('le bouton Annuler envoie statut ANNULE puis recharge les données', async () => {
    const user = userEvent.setup();
    render(<ReportingView />);
    await waitFor(() => expect(screen.getByText('CNAPS')).toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: /Appels de Fonds/ }));

    const boutonAnnuler = await screen.findByRole('button', { name: /Annuler/ });
    await user.click(boutonAnnuler);

    await waitFor(() => {
      const patch = fetchMock.mock.calls.find(([u, o]) => String(u).includes('/api/appels-fonds/') && (o as RequestInit)?.method === 'PATCH');
      expect(patch).toBeTruthy();
      const body = JSON.parse((patch![1] as RequestInit).body as string);
      expect(body.statut).toBe('ANNULE');
    });
    // Actualisation après modification : un nouveau GET suit le PATCH réussi
    await waitFor(() => {
      const gets = fetchMock.mock.calls.filter(([u, o]) => String(u).startsWith('/api/contrats') && (!o || (o as RequestInit)?.method === undefined));
      expect(gets.length).toBeGreaterThanOrEqual(2);
    });
  });
});

describe('Vue Reporting — date de paiement au fuseau plateforme', () => {
  it('marquer réglé envoie la date du jour en Antananarivo (pas UTC)', async () => {
    const user = userEvent.setup();
    render(<ReportingView />);
    await waitFor(() => expect(screen.getByText('CNAPS')).toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: /Appels de Fonds/ }));

    const bouton = await screen.findByRole('button', { name: /Marquer réglé/ });
    await user.click(bouton);

    await waitFor(() => {
      const patch = fetchMock.mock.calls.find(([u, o]) => String(u).includes('/api/appels-fonds/') && (o as RequestInit)?.method === 'PATCH');
      expect(patch).toBeTruthy();
      const body = JSON.parse((patch![1] as RequestInit).body as string);
      // La date envoyée est le jour courant au fuseau Antananarivo —
      // identique à versDateISO(new Date()) (jamais décalée d'un jour en UTC).
      expect(body.datePaiement).toBe(versDateISO(new Date()));
    });
  });
});

describe('Vue Reporting — pas de requêtes simultanées', () => {
  it('retour sur l\u2019onglet pendant un chargement en cours ne déclenche pas de doublon', async () => {
    let libere: () => void = () => {};
    const gate = new Promise<void>((resolve) => { libere = resolve; });
    let tours = 0;
    const fetchGated = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/contrats')) {
        tours++;
        return gate.then(() => ({ ok: true, status: 200, json: () => Promise.resolve(CONTRATS) }));
      }
      if (url.startsWith('/api/appels-fonds')) {
        return gate.then(() => ({ ok: true, status: 200, json: () => Promise.resolve(APPELS) }));
      }
      if (url.startsWith('/api/appels-fonds/parametrage')) {
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ societes: [] }) });
      }
      return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) });
    });
    vi.stubGlobal('fetch', fetchGated);

    render(<ReportingView />);
    await waitFor(() => expect(tours).toBe(1)); // chargement initial en cours (bloqué)

    // Retour sur l'onglet (visibilitychange) pendant que le premier
    // chargement est TOUJOURS en vol : aucun nouveau GET ne doit partir —
    // c'est la garde loadData anti-chevauchement qui protège (le clic
    // bouton est déjà neutralisé par disabled={loading}).
    document.dispatchEvent(new Event('visibilitychange'));
    document.dispatchEvent(new Event('visibilitychange'));
    await new Promise((r) => setTimeout(r, 50));
    expect(tours).toBe(1);

    libere(); // libère le premier chargement
    await waitFor(() => expect(screen.getByText('CNAPS')).toBeInTheDocument());
  });
});
