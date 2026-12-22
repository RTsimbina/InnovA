/**
 * Tests de la route GET /api/assistant/suggestions :
 *   - authentification obligatoire (401 sans token signé) ;
 *   - révocation de session appliquée (état réel du compte relu en base) ;
 *   - les suggestions calculées pour le rôle sont transmises telles quelles ;
 *   - une AssistantError (ex. rôle externe sans rattachement) renvoie son
 *     statut HTTP et son message — jamais de fuite de données ;
 *   - une erreur inattendue renvoie 500 générique.
 *
 * Le moteur de suggestions est simulé ; la chaîne d'authentification est réelle.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';

const jwtMocks = vi.hoisted(() => ({
  lireTokenSession: vi.fn(),
}));

const revocationMocks = vi.hoisted(() => ({
  verifierSessionUtilisateur: vi.fn().mockResolvedValue({ ok: true }),
}));

const suggestionsMocks = vi.hoisted(() => ({
  suggestionsDuContexte: vi.fn(),
}));

vi.mock('@/lib/jwt-session', () => ({
  lireTokenSession: jwtMocks.lireTokenSession,
}));

vi.mock('@/lib/session-revocation', () => ({
  verifierSessionUtilisateur: revocationMocks.verifierSessionUtilisateur,
}));

vi.mock('@/lib/assistant/suggestions', () => ({
  suggestionsDuContexte: suggestionsMocks.suggestionsDuContexte,
}));

vi.mock('@/lib/db', () => ({
  db: {},
}));

import { GET } from './route';
import { AssistantError } from '@/lib/assistant/types';

function requeteGet(): NextRequest {
  return new Request('http://localhost/api/assistant/suggestions', { method: 'GET' }) as unknown as NextRequest;
}

const TOKEN_INTERNE = {
  id: 'u9',
  role: 'DIRECTION_GENERALE',
  nom: 'Direction Générale',
  email: 'dg@innova.mg',
  sessionVersion: 1,
};

const SUGGESTIONS = {
  faq: [{ questionId: 'DG_VUE_ENSEMBLE', groupe: 'FAQ' as const }],
  activites: [{ questionId: 'DG_DOSSIERS_OUVERTS', groupe: 'ACTIVITES' as const, raison: '12 dossier(s) en cours.' }],
  alertes: [],
  rapports: [{ questionId: 'DG_EVOLUTION_REMBOURSEMENTS', groupe: 'RAPPORTS' as const }],
};

beforeEach(() => {
  vi.clearAllMocks();
  jwtMocks.lireTokenSession.mockResolvedValue(TOKEN_INTERNE);
  revocationMocks.verifierSessionUtilisateur.mockResolvedValue({ ok: true });
  suggestionsMocks.suggestionsDuContexte.mockResolvedValue(SUGGESTIONS);
});

describe('GET /api/assistant/suggestions', () => {
  it('renvoie 401 sans token signé', async () => {
    jwtMocks.lireTokenSession.mockResolvedValue(null);
    const res = await GET(requeteGet());
    expect(res.status).toBe(401);
    expect(suggestionsMocks.suggestionsDuContexte).not.toHaveBeenCalled();
  });

  it('applique la révocation de session (état réel du compte)', async () => {
    revocationMocks.verifierSessionUtilisateur.mockResolvedValue({ ok: false, erreur: 'Session révoquée.', statut: 401 });
    const res = await GET(requeteGet());
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.erreur).toContain('révoquée');
    expect(suggestionsMocks.suggestionsDuContexte).not.toHaveBeenCalled();
  });

  it('transmet le contexte du token signé au moteur de suggestions', async () => {
    await GET(requeteGet());
    expect(suggestionsMocks.suggestionsDuContexte).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'u9', role: 'DIRECTION_GENERALE' })
    );
  });

  it('renvoie les 4 groupes de suggestions + identité du rôle', async () => {
    const res = await GET(requeteGet());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.role).toBe('DIRECTION_GENERALE');
    expect(body.roleLabel).toBe('Direction Générale');
    expect(body.nom).toBe('Direction Générale');
    expect(body.genereLe).toBeTruthy();
    expect(body.faq).toEqual(SUGGESTIONS.faq);
    expect(body.activites).toEqual(SUGGESTIONS.activites);
    expect(body.alertes).toEqual(SUGGESTIONS.alertes);
    expect(body.rapports).toEqual(SUGGESTIONS.rapports);
  });

  it('propage une AssistantError avec son statut (rôle externe sans rattachement)', async () => {
    suggestionsMocks.suggestionsDuContexte.mockRejectedValue(
      new AssistantError('Aucun prestataire lié à votre compte. Contactez votre administrateur.', 403)
    );
    const res = await GET(requeteGet());
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.erreur).toContain('prestataire');
  });

  it('renvoie 500 générique sur une erreur inattendue (aucun détail technique)', async () => {
    suggestionsMocks.suggestionsDuContexte.mockRejectedValue(new Error('ECONNREFUSED'));
    const res = await GET(requeteGet());
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.erreur).toContain('Erreur serveur');
    expect(body.erreur).not.toContain('ECONNREFUSED');
  });
});
