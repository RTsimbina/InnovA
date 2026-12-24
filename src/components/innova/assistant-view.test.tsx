// @vitest-environment jsdom
/**
 * Test de RENDU de la vue Assistant IA 2.0 — les 7 sections du prompt (§2.B)
 * doivent être effectivement présentes à l'exécution (pas seulement compilées) :
 *   1. Conversation principale (avec saisie libre de chat)
 *   2. Historique des conversations
 *   3. Suggestions intelligentes (accueil + plan d'action priorisé + FAQ)
 *   4. Analyse des dossiers (catalogue)
 *   7. Paramètres et supervision IA
 * (les sections 5-6 sont les groupes « Analyse et rapports » / « Alertes et
 * priorités » rendus par AssistantSuggestions — leur présence est vérifiée
 * dans l'affichage suggestions.)
 *
 * Les appels serveur sont simulés : ce test vérifie le RENDU et l'ASSEMBLAGE,
 * pas la sécurité (couverte par les tests serveur).
 */
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { render, screen } from '@testing-library/react';
import AssistantView from './assistant-view';

const ISO = new Date().toISOString();

const CATALOGUE = {
  role: 'DIRECTION_GENERALE',
  total: 20,
  questions: [
    {
      id: 'DG_DOSSIERS_OUVERTS',
      categorie: 'Dossiers',
      question: 'Combien de dossiers sont actuellement ouverts ?',
      params: [],
      presentation: 'Compteur des dossiers ouverts',
      note: null,
    },
    {
      id: 'DG_DOSSIERS_RETARD',
      categorie: 'Dossiers',
      question: 'Quels dossiers sont en retard de traitement ?',
      params: [],
      presentation: 'Liste des dossiers en retard',
      note: null,
    },
  ],
  options: {},
};

const SUGGESTIONS = {
  role: 'DIRECTION_GENERALE',
  roleLabel: 'Direction Générale',
  nom: 'DG Test',
  genereLe: ISO,
  faq: [
    { questionId: 'DG_VUE_ENSEMBLE', question: 'Quelle est la situation globale de la plateforme ?', groupe: 'FAQ' },
  ],
  activites: [
    { questionId: 'DG_DOSSIERS_OUVERTS', question: 'Combien de dossiers sont actuellement ouverts ?', groupe: 'ACTIVITES', raison: '12 dossier(s) en cours de traitement.', priorite: 'BASSE', date: ISO, traceId: 'DG_DOSSIERS_OUVERTS:abc' },
  ],
  alertes: [
    { questionId: 'DG_DOSSIERS_RETARD', question: 'Quels dossiers sont en retard de traitement ?', groupe: 'ALERTES', raison: '3 dossier(s) dépassent le délai cible.', urgence: 'HAUTE', priorite: 'HAUTE', date: ISO, traceId: 'DG_DOSSIERS_RETARD:def' },
  ],
  rapports: [
    { questionId: 'DG_DELAI_MOYEN_PAIEMENT', question: 'Quel est le délai moyen entre réception et paiement ?', groupe: 'RAPPORTS' },
  ],
  priorisation: [
    { questionId: 'DG_DOSSIERS_RETARD', question: 'Quels dossiers sont en retard de traitement ?', groupe: 'PRIORISATION', raison: '3 dossier(s) dépassent le délai cible.', urgence: 'HAUTE', priorite: 'HAUTE', rang: 1, date: ISO, traceId: 'DG_DOSSIERS_RETARD:def' },
  ],
};

const SUPERVISION = {
  date: ISO,
  profil: {
    id: 'DIRECTION_GENERALE',
    libelle: 'Assistant Direction Générale',
    description: 'Périmètre : vision transversale en consultation.',
    capacites: ['Répondre à vos questions en français'],
    limites: ['Aucune écriture, aucune décision automatique'],
  },
  canalLLM: { actif: false },
  catalogue: { total: 200, uniques: 200, conforme: true },
  usage: { conversations: 2, messages: 7, conservationJours: 90 },
};

beforeAll(() => {
  // jsdom n'implémente pas scrollIntoView (utilisé par l'auto-défilement)
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('fetch', vi.fn(async (entree: unknown) => {
    const url = typeof entree === 'string' ? entree : String((entree as Request).url);
    let corps: unknown = {};
    if (url.includes('/api/assistant/suggestions')) corps = SUGGESTIONS;
    else if (url.includes('/api/assistant/conversations')) corps = { conversations: [] };
    else if (url.includes('/api/assistant/supervision')) corps = SUPERVISION;
    else if (url.includes('/api/assistant')) corps = CATALOGUE;
    return { ok: true, status: 200, json: async () => corps } as Response;
  }));
});

describe('AssistantView 2.0 — les 7 sections du prompt §2.B sont rendues', () => {
  it('rend la Conversation principale (1) avec saisie libre de chat', async () => {
    render(<AssistantView />);
    expect(await screen.findByRole('heading', { name: 'Conversation principale' })).toBeInTheDocument();
    expect(
      await screen.findByPlaceholderText(/Posez votre question en français/)
    ).toBeInTheDocument();
    // Badge du catalogue dans la conversation
    expect(await screen.findByText(/votre rôle et votre périmètre sont vérifiés/)).toBeInTheDocument();
  });

  it('rend l\u2019Historique des conversations (2) avec son état vide', async () => {
    render(<AssistantView />);
    // En-tête de section (h2) + titre de carte (h3) : 2 titres homonymes attendus
    const titres = await screen.findAllByRole('heading', { name: 'Historique des conversations' });
    expect(titres.length).toBeGreaterThanOrEqual(2);
    expect(await screen.findByText(/Aucune conversation archivée/)).toBeInTheDocument();
    expect(await screen.findByText(/visibles par vous seul/)).toBeInTheDocument();
  });

  it('rend les Suggestions intelligentes (3) avec le plan d\u2019action priorisé', async () => {
    render(<AssistantView />);
    expect(await screen.findByRole('heading', { name: 'Suggestions intelligentes' })).toBeInTheDocument();
    // Accueil personnalisé (toujours visible, même suggestions masquées)
    expect(await screen.findByText(/DG Test/)).toBeInTheDocument();
    // Plan d'action classé — rang 1, priorité haute, daté et traçable
    expect(await screen.findByRole('heading', { name: 'Recommandations de priorisation' })).toBeInTheDocument();
    expect(await screen.findByText(/PRIORITÉ HAUTE/)).toBeInTheDocument();
    expect(await screen.findByText(/trace : DG_DOSSIERS_RETARD:def/)).toBeInTheDocument();
  });

  it('rend l\u2019Analyse des dossiers (4) — catalogue du rôle dans la colonne latérale', async () => {
    render(<AssistantView />);
    expect(await screen.findByRole('heading', { name: 'Analyse des dossiers' })).toBeInTheDocument();
    expect(await screen.findByText(/20 questions pour votre rôle/)).toBeInTheDocument();
  });

  it('rend les groupes Analyse et rapports (5) et Alertes et priorités (6)', async () => {
    render(<AssistantView />);
    expect(await screen.findByRole('heading', { name: 'Analyse et rapports' })).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'Alertes et priorités' })).toBeInTheDocument();
  });

  it('rend les Paramètres et supervision IA (7) — profil et canal LLM sans secret', async () => {
    render(<AssistantView />);
    expect(await screen.findByRole('heading', { name: 'Paramètres et supervision IA' })).toBeInTheDocument();
    expect(await screen.findByText('Assistant Direction Générale')).toBeInTheDocument();
    // Le canal LLM non configuré est affiché sans aucune donnée sensible
    expect(await screen.findByText(/non configuré \(mode déterministe\)/)).toBeInTheDocument();
    expect(await screen.findByText(/aucune clé affichée/)).toBeInTheDocument();
    // Limites garanties (règle fondamentale §8 du prompt)
    expect(await screen.findByText(/Limites garanties/)).toBeInTheDocument();
  });
});
