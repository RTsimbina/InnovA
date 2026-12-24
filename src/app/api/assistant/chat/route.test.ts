// ─── Tests de POST /api/assistant/chat ───────────────────────────────────────
//   • révocation P1 : l'état du compte est relu à chaque requête ;
//   • le service du Responsable est relu EN BASE (jamais du client) et n'est
//     demandé QUE pour ce rôle ;
//   • les erreurs métier (AssistantError) sont renvoyées avec leur statut ;
//   • l'orchestrateur reçoit le message et la conversationId du client.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';

const jwtMocks = vi.hoisted(() => ({ getToken: vi.fn() }));
const revocationMocks = vi.hoisted(() => ({ verifierSessionUtilisateur: vi.fn() }));
const dbMocks = vi.hoisted(() => ({
  utilisateur: { findUnique: vi.fn() },
}));
const conversationMocks = vi.hoisted(() => ({ traiterMessageChat: vi.fn() }));

vi.mock('next-auth/jwt', () => ({ getToken: jwtMocks.getToken }));
vi.mock('@/lib/session-revocation', () => ({ verifierSessionUtilisateur: revocationMocks.verifierSessionUtilisateur }));
vi.mock('@/lib/db', () => ({ db: dbMocks }));
vi.mock('@/lib/assistant/conversation', () => ({ traiterMessageChat: conversationMocks.traiterMessageChat }));

import { POST } from './route';
import { AssistantError } from '@/lib/assistant/types';

function requetePost(body: unknown): NextRequest {
  return new Request('http://localhost/api/assistant/chat', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }) as unknown as NextRequest;
}

beforeEach(() => {
  vi.clearAllMocks();
  jwtMocks.getToken.mockResolvedValue({ id: 'u-1', role: 'SANTE', nom: 'Santé', email: 's@x.mg', sessionVersion: 1 });
  revocationMocks.verifierSessionUtilisateur.mockResolvedValue({ ok: true });
  dbMocks.utilisateur.findUnique.mockResolvedValue({ serviceResponsable: null });
  conversationMocks.traiterMessageChat.mockResolvedValue({ conversationId: 'conv-1', type: 'VIDE', texte: 'ok', mode: 'deterministe', date: '' });
});

describe('POST /api/assistant/chat', () => {
  it('session absente → 401', async () => {
    jwtMocks.getToken.mockResolvedValue(null);
    const res = await POST(requetePost({ message: 'bonjour' }));
    expect(res.status).toBe(401);
    expect(conversationMocks.traiterMessageChat).not.toHaveBeenCalled();
  });

  it('session révoquée → erreur de révocation', async () => {
    revocationMocks.verifierSessionUtilisateur.mockResolvedValue({ ok: false, erreur: 'Session révoquée.', statut: 401 });
    const res = await POST(requetePost({ message: 'bonjour' }));
    expect(res.status).toBe(401);
    expect(conversationMocks.traiterMessageChat).not.toHaveBeenCalled();
  });

  it('corps invalide (JSON cassé) → 400 sans orchestrateur', async () => {
    const req = new Request('http://localhost/api/assistant/chat', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{invalide',
    }) as unknown as NextRequest;
    const res = await POST(req);
    expect(res.status).toBe(400);
    expect(conversationMocks.traiterMessageChat).not.toHaveBeenCalled();
  });

  it('rôle interne NON-RS : aucun lookup serviceResponsable', async () => {
    await POST(requetePost({ message: 'bonjour' }));
    expect(dbMocks.utilisateur.findUnique).not.toHaveBeenCalled();
    expect(conversationMocks.traiterMessageChat).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'SANTE' }), 'bonjour', undefined, null, expect.anything()
    );
  });

  it('RESPONSABLE_SERVICE : le service est relu EN BASE et transmis au profil', async () => {
    jwtMocks.getToken.mockResolvedValue({ id: 'u-rs', role: 'RESPONSABLE_SERVICE', nom: 'RS', email: 'rs@x.mg', sessionVersion: 1 });
    dbMocks.utilisateur.findUnique.mockResolvedValue({ serviceResponsable: 'TECHNIQUE' });
    await POST(requetePost({ message: 'bonjour', conversationId: 'conv-9' }));
    expect(dbMocks.utilisateur.findUnique).toHaveBeenCalledWith({
      where: { id: 'u-rs' },
      select: { serviceResponsable: true },
    });
    expect(conversationMocks.traiterMessageChat).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'RESPONSABLE_SERVICE' }), 'bonjour', 'conv-9', 'TECHNIQUE', expect.anything()
    );
  });

  it('AssistantError → statut métier conservé (ex. 404 conversation inconnue)', async () => {
    conversationMocks.traiterMessageChat.mockRejectedValue(new AssistantError('Conversation inconnue ou inaccessible.', 404));
    const res = await POST(requetePost({ message: 'bonjour', conversationId: 'x' }));
    expect(res.status).toBe(404);
  });

  it('erreur inattendue → 500 générique (aucune fuite technique)', async () => {
    conversationMocks.traiterMessageChat.mockRejectedValue(new Error('boom'));
    const res = await POST(requetePost({ message: 'bonjour' }));
    expect(res.status).toBe(500);
    const data = await res.json();
    expect(data.erreur).not.toContain('boom');
  });
});
