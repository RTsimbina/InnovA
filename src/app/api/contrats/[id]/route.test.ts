/**
 * AUDIT REPORTING 2026-12 — gardes d'isolation sur /api/contrats (accès
 * indirects par identifiants) et /api/contrats/[id] (PUT/DELETE).
 *
 * Problème corrigé et verrouillé : PUT et DELETE de /api/contrats/[id]
 * n'appliquaient AUCUN périmètre (l'import refuserHorsPerimetre était présent
 * sans être appelé) et POST /api/contrats non plus — la matrice Edge refuse
 * déjà les rôles externes pour l'écriture, mais la défense en profondeur
 * fail-closed (data-isolation.ts) est désormais appliquée comme sur les
 * autres routes :
 *   - PRESTATAIRE / rôle inconnu / externe sans société → 403 ;
 *   - rôle externe avec société : le contrat visé doit appartenir à SA
 *     société (404 sinon — l'existence d'un contrat d'une autre société
 *     n'est pas révélée).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';
import { Decimal } from '@/lib/money';

// ─── Mocks (hoistés) ─────────────────────────────────────────────────────────

const dbMocks = vi.hoisted(() => ({
  contratFindUnique: vi.fn(),
  contratUpdate: vi.fn(),
  contratDelete: vi.fn(),
  contratCreate: vi.fn(),
  societeFindUnique: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  db: {
    contrat: {
      findUnique: dbMocks.contratFindUnique,
      update: dbMocks.contratUpdate,
      delete: dbMocks.contratDelete,
      create: dbMocks.contratCreate,
    },
    societe: { findUnique: dbMocks.societeFindUnique },
  },
}));

vi.mock('@/lib/authorize', () => ({
  checkAuth: vi.fn().mockResolvedValue(null),
}));

vi.mock('@/lib/audit-log', () => ({
  logAuditOperation: vi.fn().mockResolvedValue(null),
  logParametreChange: vi.fn().mockResolvedValue(null),
  getUserInfoFromRequest: vi.fn().mockResolvedValue({ nom: 'Test', id: 'u-1' }),
}));

import { POST } from '../route';
import { GET, PUT, DELETE } from './route';

const CONTRAT_S1 = {
  id: 'c-1',
  societeId: 's-1',
  reference: 'CTR-001',
  budgetAnnuel: new Decimal(10_000_000),
  budgetUtilise: new Decimal(0),
  dateDebut: new Date('2026-01-01T00:00:00.000Z'),
  dateFin: new Date('2026-12-31T00:00:00.000Z'),
  statut: 'ACTIF',
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  societe: { id: 's-1', nom: 'CNAPS' },
  appelsDeFonds: [],
  _count: { appelsDeFonds: 0 },
};

function requete(method: string, body?: unknown, role = 'ADMINISTRATEUR', societeId = ''): NextRequest {
  const url = 'http://localhost/api/contrats/c-1';
  const r = new Request(url, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'x-user-role': role,
      'x-user-societeid': societeId,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  Object.defineProperty(r, 'nextUrl', { value: new URL(url) });
  return r as unknown as NextRequest;
}

function params(id: string) {
  return { params: Promise.resolve({ id }) };
}

beforeEach(() => {
  vi.clearAllMocks();
  // Le findUnique RESPECTE le where passé par la route (societeId imposé
  // pour les rôles restreints → null si le contrat appartient à une autre
  // société, comme Prisma le ferait réellement).
  dbMocks.contratFindUnique.mockImplementation(({ where }: { where: { id: string; societeId?: string } }) =>
    where.societeId && where.societeId !== CONTRAT_S1.societeId
      ? Promise.resolve(null)
      : Promise.resolve(CONTRAT_S1)
  );
  dbMocks.contratUpdate.mockResolvedValue(CONTRAT_S1);
  dbMocks.contratDelete.mockResolvedValue(CONTRAT_S1);
});

describe('PUT /api/contrats/[id] — garde fail-closed (défense en profondeur)', () => {
  it('PRESTATAIRE → 403, aucune écriture', async () => {
    const res = await PUT(requete('PUT', { reference: 'X' }, 'PRESTATAIRE'), params('c-1'));
    expect(res.status).toBe(403);
    expect(dbMocks.contratUpdate).not.toHaveBeenCalled();
  });

  it('rôle inconnu → 403 (fail-closed par défaut)', async () => {
    const res = await PUT(requete('PUT', { reference: 'X' }, 'ROLE_INVENTE'), params('c-1'));
    expect(res.status).toBe(403);
  });

  it('rôle externe SANS société → 403 (compte mal provisionné)', async () => {
    const res = await PUT(requete('PUT', { reference: 'X' }, 'CONTACT_ENTREPRISE', ''), params('c-1'));
    expect(res.status).toBe(403);
    expect(dbMocks.contratUpdate).not.toHaveBeenCalled();
  });

  it('rôle externe avec société : contrat d\u2019une AUTRE société → 404', async () => {
    const res = await PUT(requete('PUT', { reference: 'X' }, 'CONTACT_ENTREPRISE', 's-99'), params('c-1'));
    expect(res.status).toBe(404);
    expect(dbMocks.contratUpdate).not.toHaveBeenCalled();
  });

  it('rôle interne → la modification procède normalement', async () => {
    const res = await PUT(requete('PUT', { reference: 'CTR-001-BIS' }), params('c-1'));
    expect(res.status).toBe(200);
    expect(dbMocks.contratUpdate).toHaveBeenCalled();
  });
});

describe('DELETE /api/contrats/[id] — garde fail-closed', () => {
  it('PRESTATAIRE → 403, aucune suppression', async () => {
    const res = await DELETE(requete('DELETE', undefined, 'PRESTATAIRE'), params('c-1'));
    expect(res.status).toBe(403);
    expect(dbMocks.contratDelete).not.toHaveBeenCalled();
  });

  it('rôle externe avec société : contrat d\u2019une autre société → 404', async () => {
    const res = await DELETE(requete('DELETE', undefined, 'CONTACT_ENTREPRISE', 's-99'), params('c-1'));
    expect(res.status).toBe(404);
    expect(dbMocks.contratDelete).not.toHaveBeenCalled();
  });
});

describe('GET /api/contrats/[id] — périmètre sur identifiant indirect', () => {
  it('rôle externe : le where impose sa société (404 hors périmètre)', async () => {
    await GET(requete('GET', undefined, 'CONTACT_ENTREPRISE', 's-1'), params('c-1'));
    expect(dbMocks.contratFindUnique.mock.calls[0][0].where).toEqual({ id: 'c-1', societeId: 's-1' });
  });
});

describe('POST /api/contrats — garde fail-closed', () => {
  it('PRESTATAIRE → 403, aucune création', async () => {
    const r = new Request('http://localhost/api/contrats', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-user-role': 'PRESTATAIRE' },
      body: JSON.stringify({ societeId: 's-1', reference: 'CTR-9', budgetAnnuel: 1000, dateDebut: '2026-01-01', dateFin: '2026-12-31', statut: 'ACTIF' }),
    });
    Object.defineProperty(r, 'nextUrl', { value: new URL('http://localhost/api/contrats') });
    const res = await POST(r as unknown as NextRequest);
    expect(res.status).toBe(403);
    expect(dbMocks.contratCreate).not.toHaveBeenCalled();
  });
});
