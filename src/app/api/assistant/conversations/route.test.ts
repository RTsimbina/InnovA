// ─── Tests de l'historique de conversations (isolation §4) ───────────────────
//   • GET /api/assistant/conversations : liste strictement personnelle
//     (filtre userId du token) ;
//   • GET /api/assistant/conversations/[id] : la conversation d'un autre
//     utilisateur est inconnue (404, aucun oracle) ;
//   • DELETE [id] : deleteMany contraint par userId — suppression hors
//     périmètre impossible.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';

const jwtMocks = vi.hoisted(() => ({ getToken: vi.fn() }));
const revocationMocks = vi.hoisted(() => ({ verifierSessionUtilisateur: vi.fn() }));
const dbMocks = vi.hoisted(() => ({
  assistantConversation: {
    findFirst: vi.fn(),
    findMany: vi.fn().mockResolvedValue([]),
    deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
  },
  assistantMessage: { findMany: vi.fn().mockResolvedValue([]) },
}));

vi.mock('next-auth/jwt', () => ({ getToken: jwtMocks.getToken }));
vi.mock('@/lib/session-revocation', () => ({ verifierSessionUtilisateur: revocationMocks.verifierSessionUtilisateur }));
vi.mock('@/lib/db', () => ({ db: dbMocks }));

import { GET as lister } from './route';
import { GET as lire, DELETE as supprimer } from './[id]/route';

function requete(): NextRequest {
  return new Request('http://localhost/api/assistant/conversations', { method: 'GET' }) as unknown as NextRequest;
}
function requeteId(id: string, method = 'GET'): NextRequest {
  return new Request(`http://localhost/api/assistant/conversations/${id}`, { method }) as unknown as NextRequest;
}
const paramsDe = (id: string) => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  vi.clearAllMocks();
  jwtMocks.getToken.mockResolvedValue({ id: 'u-1', role: 'TECHNIQUE', nom: 'T', email: 't@x.mg', sessionVersion: 1 });
  revocationMocks.verifierSessionUtilisateur.mockResolvedValue({ ok: true });
  dbMocks.assistantConversation.findMany.mockResolvedValue([]);
  dbMocks.assistantConversation.findFirst.mockResolvedValue(null);
  dbMocks.assistantConversation.deleteMany.mockResolvedValue({ count: 0 });
});

describe('GET /api/assistant/conversations — liste personnelle', () => {
  it('filtre TOUJOURS par le userId du token signé', async () => {
    await lister(requete());
    expect(dbMocks.assistantConversation.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'u-1' } })
    );
  });

  it('session révoquée → 401', async () => {
    revocationMocks.verifierSessionUtilisateur.mockResolvedValue({ ok: false, erreur: 'révoquée', statut: 401 });
    const res = await lister(requete());
    expect(res.status).toBe(401);
  });
});

describe('GET/DELETE /api/assistant/conversations/[id] — isolation stricte', () => {
  it('conversation d\u2019un autre utilisateur → 404 (aucun oracle d\u2019existence)', async () => {
    dbMocks.assistantConversation.findFirst.mockResolvedValue(null);
    const res = await lire(requeteId('conv-autre'), paramsDe('conv-autre'));
    expect(res.status).toBe(404);
    expect(dbMocks.assistantMessage.findMany).not.toHaveBeenCalled();
  });

  it('findFirst est contraint par id + userId (jamais l\u2019id seul)', async () => {
    dbMocks.assistantConversation.findFirst.mockResolvedValue({ id: 'conv-1', titre: 'T', role: 'TECHNIQUE', createdAt: new Date(), updatedAt: new Date() });
    dbMocks.assistantMessage.findMany.mockResolvedValue([]);
    await lire(requeteId('conv-1'), paramsDe('conv-1'));
    expect(dbMocks.assistantConversation.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'conv-1', userId: 'u-1' } })
    );
  });

  it('DELETE hors périmètre → 404 et aucun message supprimé', async () => {
    dbMocks.assistantConversation.deleteMany.mockResolvedValue({ count: 0 });
    const res = await supprimer(requeteId('conv-autre', 'DELETE'), paramsDe('conv-autre'));
    expect(res.status).toBe(404);
    expect(dbMocks.assistantConversation.deleteMany).toHaveBeenCalledWith({ where: { id: 'conv-autre', userId: 'u-1' } });
  });

  it('DELETE de sa propre conversation → supprimé (cascade messages)', async () => {
    dbMocks.assistantConversation.deleteMany.mockResolvedValue({ count: 1 });
    const res = await supprimer(requeteId('conv-1', 'DELETE'), paramsDe('conv-1'));
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.supprime).toBe(true);
  });
});
