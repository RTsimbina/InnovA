/**
 * AUDIT REPORTING 2026-12 — isolation des données par société sur
 * /api/appels-fonds (GET et PATCH).
 *
 * Problème corrigé et verrouillé : la liste et la modification des appels de
 * fonds n'appliquaient AUCUN périmètre (contrairement à /api/contrats) — le
 * pattern fail-closed de data-isolation.ts est désormais appliqué partout :
 *   - GET : rôles externes limités aux appels de LEUR société (filtre via la
 *     relation contrat, AppelDeFonds ne porte pas societeId) ;
 *   - rôle externe sans société / PRESTATAIRE / rôle inconnu → 403 ;
 *   - PATCH : l'appel d'une autre société n'est pas modifiable (403).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';
import { Decimal } from '@/lib/money';

// ─── Mocks (hoistés) ─────────────────────────────────────────────────────────

const txMocks = vi.hoisted(() => ({
  queryRaw: vi.fn().mockResolvedValue([]),
  appelFindUnique: vi.fn(),
  appelUpdate: vi.fn(),
  appelAggregate: vi.fn(),
  contratFindUnique: vi.fn(),
  contratUpdate: vi.fn(),
}));

const dbMocks = vi.hoisted(() => ({
  appelFindMany: vi.fn(),
  transaction: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  db: {
    appelDeFonds: { findMany: dbMocks.appelFindMany },
    $transaction: dbMocks.transaction,
  },
}));

vi.mock('@/lib/authorize', () => ({
  checkAuth: vi.fn().mockResolvedValue(null),
}));

vi.mock('@/lib/audit-log', () => ({
  logAuditOperation: vi.fn().mockResolvedValue(null),
  getUserInfoFromRequest: vi.fn().mockResolvedValue({ nom: 'Test', id: 'u-1' }),
}));

import { GET, POST } from './route';
import { PATCH } from './[id]/route';

function requeteGet(query = '', headers: Record<string, string> = {}): NextRequest {
  const r = new Request(`http://localhost/api/appels-fonds${query}`, {
    headers: {
      'x-user-role': headers['x-user-role'] ?? 'ADMINISTRATEUR',
      'x-user-societeid': headers['x-user-societeid'] ?? '',
    },
  });
  Object.defineProperty(r, 'nextUrl', { value: new URL(`http://localhost/api/appels-fonds${query}`) });
  return r as unknown as NextRequest;
}

function requetePatch(body: unknown, role: string, societeId = ''): NextRequest {
  const r = new Request('http://localhost/api/appels-fonds/a-1', {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      'x-user-role': role,
      'x-user-societeid': societeId,
    },
    body: JSON.stringify(body),
  });
  Object.defineProperty(r, 'nextUrl', { value: new URL('http://localhost/api/appels-fonds/a-1') });
  return r as unknown as NextRequest;
}

beforeEach(() => {
  vi.clearAllMocks();
  dbMocks.appelFindMany.mockResolvedValue([]);
  dbMocks.transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) =>
    fn({
      $queryRaw: txMocks.queryRaw,
      appelDeFonds: {
        findUnique: txMocks.appelFindUnique,
        update: txMocks.appelUpdate,
        aggregate: txMocks.appelAggregate,
      },
      contrat: {
        findUnique: txMocks.contratFindUnique,
        update: txMocks.contratUpdate,
      },
    })
  );
  txMocks.appelUpdate.mockResolvedValue({ id: 'a-1' });
});

describe('GET /api/appels-fonds — isolation par société', () => {
  it('rôle externe restreint : filtre via la relation contrat (societeId)', async () => {
    await GET(requeteGet('', { 'x-user-role': 'CONTACT_ENTREPRISE', 'x-user-societeid': 's-1' }));
    const where = dbMocks.appelFindMany.mock.calls[0][0].where;
    expect(where.contrat).toEqual({ societeId: 's-1' });
  });

  it('rôle externe sans société → 403 fail-closed (aucune liste)', async () => {
    const res = await GET(requeteGet('', { 'x-user-role': 'CONTACT_ENTREPRISE', 'x-user-societeid': '' }));
    expect(res.status).toBe(403);
    expect(dbMocks.appelFindMany).not.toHaveBeenCalled();
  });

  it('rôle interne : périmètre global (aucun filtre société ajouté)', async () => {
    await GET(requeteGet('?statut=EN_ATTENTE'));
    const where = dbMocks.appelFindMany.mock.calls[0][0].where;
    expect(where.contrat).toBeUndefined();
    expect(where.statut).toBe('EN_ATTENTE');
  });
});

describe('PATCH /api/appels-fonds/[id] — isolation par société', () => {
  it("l'appel d'une AUTRE société n'est pas modifiable par un rôle externe (403)", async () => {
    txMocks.appelFindUnique.mockResolvedValue({
      id: 'a-1', statut: 'EN_ATTENTE', montant: new Decimal(2_000_000),
      contratId: 'c-1', contrat: { id: 'c-1', societeId: 's-autre' },
    });
    const res = await PATCH(
      requetePatch({ statut: 'REGLE', datePaiement: '2026-12-17' }, 'CONTACT_ENTREPRISE', 's-1'),
      { params: Promise.resolve({ id: 'a-1' }) }
    );
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.erreur).toContain('autre société');
    expect(txMocks.appelUpdate).not.toHaveBeenCalled();
  });

  it("l'appel de SA propre société reste modifiable", async () => {
    txMocks.appelFindUnique.mockResolvedValue({
      id: 'a-1', statut: 'EN_ATTENTE', montant: new Decimal(2_000_000),
      contratId: 'c-1', contrat: { id: 'c-1', societeId: 's-1' },
    });
    txMocks.appelAggregate.mockResolvedValue({ _sum: { montant: new Decimal(2_000_000) } });
    txMocks.contratFindUnique.mockResolvedValue({ id: 'c-1', budgetAnnuel: new Decimal(10_000_000) });
    txMocks.contratUpdate.mockResolvedValue({ id: 'c-1' });
    const res = await PATCH(
      requetePatch({ statut: 'REGLE', datePaiement: '2026-12-17' }, 'CONTACT_ENTREPRISE', 's-1'),
      { params: Promise.resolve({ id: 'a-1' }) }
    );
    expect(res.status).toBe(200);
    expect(txMocks.appelUpdate).toHaveBeenCalled();
  });

  it('POST : rôle externe sans société → 403 avant toute écriture', async () => {
    const r = new Request('http://localhost/api/appels-fonds', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-user-role': 'CONTACT_ENTREPRISE', 'x-user-societeid': '' },
      body: JSON.stringify({ contratId: 'c-1', montant: 1_000_000, dateAppel: '2026-12-01' }),
    });
    Object.defineProperty(r, 'nextUrl', { value: new URL('http://localhost/api/appels-fonds') });
    const res = await POST(r as unknown as NextRequest);
    expect(res.status).toBe(403);
    expect(dbMocks.transaction).not.toHaveBeenCalled();
  });
});
