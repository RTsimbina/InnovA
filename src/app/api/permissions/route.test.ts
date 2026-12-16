/**
 * Tests de /api/permissions — espace unique d'administration des accès.
 * ────────────────────────────────────────────────────────────────────────────
 * Appels directs des handlers (comme un client forgé) : la garde checkAuth
 * est simulée côté JWT, la couche Prisma mockée. Couvre :
 *   - GET liste : rôles internes uniquement ;
 *   - GET détail : effectifs + surcharges + plafonds Edge ;
 *   - PUT : validation (module inconnu, niveau invalide, dépassement de
 *     plafond Edge), garde anti-auto-verrouillage, écriture + journal.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';

// ─── Mocks hoistés ───────────────────────────────────────────────────────────

const dbMocks = vi.hoisted(() => ({
  utilisateurFindMany: vi.fn(),
  utilisateurFindUnique: vi.fn(),
  permissionFindMany: vi.fn(),
  permissionUpsert: vi.fn(),
  permissionDeleteMany: vi.fn(),
  transaction: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  db: {
    utilisateur: {
      findMany: dbMocks.utilisateurFindMany,
      findUnique: dbMocks.utilisateurFindUnique,
    },
    permissionUtilisateur: {
      findMany: dbMocks.permissionFindMany,
      upsert: dbMocks.permissionUpsert,
      deleteMany: dbMocks.permissionDeleteMany,
    },
    // Sauvegarde ATOMIQUE (audit 16/12/2026) : le client de transaction
    // délègue aux mêmes spies que db (écritures comptées une fois).
    $transaction: dbMocks.transaction,
  },
}));

vi.mock('@/lib/authorize', () => ({
  // checkAuth → null : requête authentifiée ADMIN (la garde Edge est testée
  // ailleurs via matchPermission).
  checkAuth: vi.fn(async () => null),
}));

const auditMocks = vi.hoisted(() => ({
  getUserInfoFromRequest: vi.fn(),
  logAuditOperation: vi.fn(),
}));

vi.mock('@/lib/audit-log', () => ({
  getUserInfoFromRequest: auditMocks.getUserInfoFromRequest,
  logAuditOperation: auditMocks.logAuditOperation,
}));

import { GET, PUT } from './route';

const ADMIN = { id: 'admin1', nom: 'Admin InnovA', role: 'ADMINISTRATEUR' };
const DG_USER = { id: 'u-dg', nom: 'DG Randria', email: 'dg@innova.mg', role: 'DIRECTION_GENERALE', actif: true, serviceResponsable: null };

function reqGet(url: string): NextRequest {
  return new Request(url) as unknown as NextRequest;
}

function reqPut(url: string, body: unknown): NextRequest {
  return new Request(url, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }) as unknown as NextRequest;
}

beforeEach(() => {
  vi.clearAllMocks();
  auditMocks.getUserInfoFromRequest.mockResolvedValue(ADMIN);
  auditMocks.logAuditOperation.mockResolvedValue('op-1');
  // La transaction exécute le callback avec un client déléguant aux mêmes
  // spies (Prisma) — les écritures sont comptées une seule fois.
  dbMocks.transaction.mockImplementation((cb: (tx: unknown) => Promise<void>) =>
    cb({
      permissionUtilisateur: {
        upsert: (...a: unknown[]) => dbMocks.permissionUpsert(...a),
        deleteMany: (...a: unknown[]) => dbMocks.permissionDeleteMany(...a),
      },
    }));
});

// ─── GET ─────────────────────────────────────────────────────────────────────

describe('GET /api/permissions', () => {
  it('liste les utilisateurs INTERNES uniquement (portails hors matrice)', async () => {
    dbMocks.utilisateurFindMany.mockResolvedValue([DG_USER]);
    const res = await GET(reqGet('https://innova.test/api/permissions'));
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.utilisateurs).toHaveLength(1);
    // where role notIn externes — vérifie le filtre serveur
    const where = dbMocks.utilisateurFindMany.mock.calls[0][0].where;
    expect(where.role.notIn).toEqual(['PORTAIL_CLIENT', 'CONTACT_ENTREPRISE', 'PRESTATAIRE']);
  });

  it('détail : effectifs = défauts du rôle + surcharges, plafonds fournis', async () => {
    dbMocks.utilisateurFindUnique.mockResolvedValue(DG_USER);
    // Traçabilité : le nom de l'accordeur est résolu côté serveur.
    dbMocks.utilisateurFindMany.mockResolvedValue([ADMIN]);
    dbMocks.permissionFindMany.mockResolvedValue([{ vue: 'comptabilite', niveau: 'CONSULTATION', accordeParId: 'admin1', updatedAt: new Date('2026-12-16T09:00:00Z') }]);
    const res = await GET(reqGet('https://innova.test/api/permissions?utilisateurId=u-dg'));
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.utilisateur.role).toBe('DIRECTION_GENERALE');
    expect(data.effectifs.comptabilite).toBe('CONSULTATION'); // surcharge (restriction)
    expect(data.effectifs.dossiers).toBe('MODIFICATION');     // défaut DG (matrice 14/12/2026)
    expect(data.effectifs.aide).toBe('MODIFICATION');         // défaut DG (§2)
    expect(data.plafonds.comptabilite).toBe('MODIFICATION');  // plafond Edge DG = défaut hérité
    expect(data.plafonds.utilisateurs).toBe('MODIFICATION');  // baseline complète = défaut hérité
    expect(data.plafonds.portail).toBe('AUCUN');              // module réservé à l'ADMINISTRATEUR
    // Surcharges normalisées en DICTIONNAIRE (vue → niveau) + métadonnées :
    // l'éditeur distingue l'héritage d'une surcharge et affiche l'accordeur.
    expect(data.surcharges).toEqual({ comptabilite: 'CONSULTATION' });
    expect(data.surchargesMeta.comptabilite).toEqual({
      accordeParNom: 'Admin InnovA',
      accordeLe: '2026-12-16T09:00:00.000Z',
    });
  });

  it('404 pour un utilisateur inconnu', async () => {
    dbMocks.utilisateurFindUnique.mockResolvedValue(null);
    const res = await GET(reqGet('https://innova.test/api/permissions?utilisateurId=inexistant'));
    expect(res.status).toBe(404);
  });

  it('400 pour un compte de portail (hors matrice)', async () => {
    dbMocks.utilisateurFindUnique.mockResolvedValue({ ...DG_USER, role: 'PORTAIL_CLIENT' });
    const res = await GET(reqGet('https://innova.test/api/permissions?utilisateurId=u-portail'));
    expect(res.status).toBe(400);
  });
});

// ─── PUT ─────────────────────────────────────────────────────────────────────

describe('PUT /api/permissions', () => {
  it('enregistre une surcharge CONSULTATION ≤ plafond dans UNE transaction et journalise', async () => {
    dbMocks.utilisateurFindUnique.mockResolvedValue(DG_USER);
    dbMocks.permissionFindMany
      .mockResolvedValueOnce([])   // surcharges AVANT l'écriture
      .mockResolvedValue([{ vue: 'technique', niveau: 'CONSULTATION', accordeParId: 'admin1', updatedAt: new Date() }]); // APRÈS écriture
    dbMocks.permissionUpsert.mockResolvedValue({});
    dbMocks.permissionDeleteMany.mockResolvedValue({ count: 1 });

    const res = await PUT(reqPut('https://innova.test/api/permissions', {
      utilisateurId: 'u-dg',
      permissions: { technique: 'CONSULTATION', journal: null },
    }));
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.ok).toBe(true);
    // Atomicité §7 : les écritures passent par UNE transaction.
    expect(dbMocks.transaction).toHaveBeenCalledTimes(1);
    expect(dbMocks.permissionUpsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { utilisateurId_vue: { utilisateurId: 'u-dg', vue: 'technique' } },
      create: expect.objectContaining({ niveau: 'CONSULTATION', accordeParId: 'admin1' }),
    }));
    expect(dbMocks.permissionDeleteMany).toHaveBeenCalledWith({ where: { utilisateurId: 'u-dg', vue: 'journal' } });
    expect(auditMocks.logAuditOperation).toHaveBeenCalledTimes(1);
    expect(auditMocks.logAuditOperation.mock.calls[0][0]).toEqual(expect.objectContaining({
      entite: 'Utilisateur',
      entiteId: 'u-dg',
      action: 'MODIFICATION',
      objet: expect.stringContaining('DG Randria'), // l'utilisateur CONCERNÉ est nommé (§10)
    }));
    // Journalisation §10 : l'ORIGINE (héritage / surcharge) accompagne le niveau.
    const params = auditMocks.logAuditOperation.mock.calls[0][0];
    expect(params.nouveau['technique']).toBe('CONSULTATION — surcharge individuelle');
    expect(params.ancien['technique']).toBe('MODIFICATION — héritage du rôle');
  });

  it('400 si un module est inconnu', async () => {
    dbMocks.utilisateurFindUnique.mockResolvedValue(DG_USER);
    const res = await PUT(reqPut('https://innova.test/api/permissions', {
      utilisateurId: 'u-dg',
      permissions: { 'module-fantome': 'CONSULTATION' },
    }));
    expect(res.status).toBe(400);
    expect((await res.json()).erreur).toContain('Module inconnu');
  });

  it('400 si le niveau dépasse le plafond Edge du rôle (DG ADMINISTRATION sur comptabilite)', async () => {
    dbMocks.utilisateurFindUnique.mockResolvedValue(DG_USER);
    const res = await PUT(reqPut('https://innova.test/api/permissions', {
      utilisateurId: 'u-dg',
      permissions: { comptabilite: 'ADMINISTRATION' }, // plafond DG = MODIFICATION
    }));
    expect(res.status).toBe(400);
    expect((await res.json()).erreur).toContain('périmètre du rôle');
  });

  it('400 si la surcharge vise un module hors périmètre du rôle (DG portail)', async () => {
    dbMocks.utilisateurFindUnique.mockResolvedValue(DG_USER);
    const res = await PUT(reqPut('https://innova.test/api/permissions', {
      utilisateurId: 'u-dg',
      permissions: { portail: 'CONSULTATION' }, // plafond DG = AUCUN
    }));
    expect(res.status).toBe(400);
    expect((await res.json()).erreur).toContain('périmètre du rôle');
  });

  it('400 si l\u2019administrateur modifie ses propres accès (auto-verrouillage)', async () => {
    dbMocks.utilisateurFindUnique.mockResolvedValue({ ...DG_USER, id: 'admin1', role: 'ADMINISTRATEUR' });
    const res = await PUT(reqPut('https://innova.test/api/permissions', {
      utilisateurId: 'admin1',
      permissions: { journal: 'CONSULTATION' },
    }));
    expect(res.status).toBe(400);
    expect((await res.json()).erreur).toContain('propres accès');
  });

  it('400 si le corps est incomplet', async () => {
    const res = await PUT(reqPut('https://innova.test/api/permissions', { utilisateurId: 'u-dg' }));
    expect(res.status).toBe(400);
  });
});
