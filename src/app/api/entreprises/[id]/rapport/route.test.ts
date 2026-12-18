/**
 * AUDIT REPORTING 2026-12 — tests de la route /api/entreprises/[id]/rapport.
 *
 * Problèmes corrigés et verrouillés ici :
 *   - le délai moyen de paiement était CODÉ EN DUR À 0 → calculé sur la
 *     période du rapport et la société (définition métier documentée dans
 *     kpi-queries.ts : moyenne datePaiement − dateReception des dossiers
 *     PAYE reçus dans la période) ;
 *   - le volume mensuel était VIDE → rempli avec l'année de CETTE société ;
 *   - mois/annee n'étaient PAS validés (parseInt → NaN/0/13 acceptés) →
 *     400 explicite, jamais de recours silencieux à la période courante
 *     pour des paramètres présents mais invalides ;
 *   - bornes mensuelles calculées par calculePlage (fuseau plateforme,
 *     source unique partagée avec les agrégats et la vue Reporting).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';
import { Decimal } from '@/lib/money';

// ─── Mocks (hoistés) ─────────────────────────────────────────────────────────

const dbMocks = vi.hoisted(() => ({
  societeFindUnique: vi.fn(),
  dossierAggregate: vi.fn(),
  dossierGroupBy: vi.fn(),
  appelFindMany: vi.fn(),
  queryRaw: vi.fn(),
}));

const kpiMocks = vi.hoisted(() => ({
  getAvgDelaiPaiement: vi.fn().mockResolvedValue(12.34),
  getMonthlyVolume: vi.fn().mockResolvedValue([
    { mois: '2026-01', nbDossiers: 5 },
    { mois: '2026-02', nbDossiers: 7 },
    { mois: '2026-03', nbDossiers: 9 },
  ]),
  round2: vi.fn((n: number | null | undefined) => (n == null ? 0 : Math.round(n * 100) / 100)),
}));

const rapportMocks = vi.hoisted(() => ({
  genererRapportMensuel: vi.fn().mockResolvedValue(Buffer.from('%PDF-1.4 test')),
}));

vi.mock('@/lib/db', () => ({
  db: {
    societe: { findUnique: dbMocks.societeFindUnique },
    dossier: {
      aggregate: dbMocks.dossierAggregate,
      groupBy: dbMocks.dossierGroupBy,
    },
    appelDeFonds: { findMany: dbMocks.appelFindMany },
    $queryRaw: dbMocks.queryRaw,
  },
}));

vi.mock('@/lib/kpi-queries', () => ({
  getAvgDelaiPaiement: kpiMocks.getAvgDelaiPaiement,
  getMonthlyVolume: kpiMocks.getMonthlyVolume,
  round2: kpiMocks.round2,
}));

vi.mock('@/lib/generate-report', () => ({
  genererRapportMensuel: rapportMocks.genererRapportMensuel,
}));

vi.mock('@/lib/authorize', () => ({
  checkAuth: vi.fn().mockResolvedValue(null),
}));

import { GET } from './route';

function requeteGet(id: string, query = '', role = 'ADMINISTRATEUR'): NextRequest {
  const r = new Request(`http://localhost/api/entreprises/${id}/rapport${query}`, {
    headers: { 'x-user-role': role, 'x-user-societeid': '' },
  });
  Object.defineProperty(r, 'nextUrl', { value: new URL(`http://localhost/api/entreprises/${id}/rapport${query}`) });
  return r as unknown as NextRequest;
}

const SOCIETE = {
  id: 's-1',
  nom: 'CNAPS',
  contrats: [
    {
      reference: 'CTR-001',
      budgetAnnuel: new Decimal(10_000_000),
      statut: 'ACTIF',
      appelsDeFonds: [
        { montant: new Decimal(4_000_000), statut: 'EN_ATTENTE' },
        { montant: new Decimal(2_000_000), statut: 'REGLE' },
        { montant: new Decimal(3_000_000), statut: 'ANNULE' },
      ],
    },
  ],
};

function params() {
  return { params: Promise.resolve({ id: 's-1' }) };
}

beforeEach(() => {
  vi.clearAllMocks();
  dbMocks.societeFindUnique.mockResolvedValue(SOCIETE);
  dbMocks.dossierAggregate.mockResolvedValue({
    _sum: { montantReclame: new Decimal(5_000_000), montantPaye: new Decimal(3_000_000), montantValide: new Decimal(4_000_000) },
    _count: 12,
  });
  dbMocks.dossierGroupBy.mockResolvedValue([
    { statut: 'RECU', _count: { statut: 6 } },
    { statut: 'PAYE', _count: { statut: 4 } },
    { statut: 'REJETE', _count: { statut: 2 } },
  ]);
  dbMocks.appelFindMany.mockResolvedValue([]);
  dbMocks.queryRaw.mockResolvedValue([]);
});

describe('GET /api/entreprises/[id]/rapport — garde fail-closed', () => {
  it('PRESTATAIRE → 403 (aucun PDF)', async () => {
    const res = await GET(requeteGet('s-1', '?mois=3&annee=2026', 'PRESTATAIRE'), params());
    expect(res.status).toBe(403);
    expect(rapportMocks.genererRapportMensuel).not.toHaveBeenCalled();
  });

  it('rôle inconnu → 403 (fail-closed par défaut)', async () => {
    const res = await GET(requeteGet('s-1', '?mois=3&annee=2026', 'ROLE_INVENTE'), params());
    expect(res.status).toBe(403);
  });
});

describe('GET /api/entreprises/[id]/rapport — validation de la période (400)', () => {
  it('mois=13 → 400 (avant : accepté silencieusement)', async () => {
    const res = await GET(requeteGet('s-1', '?mois=13&annee=2026'), params());
    expect(res.status).toBe(400);
    expect(rapportMocks.genererRapportMensuel).not.toHaveBeenCalled();
  });

  it('mois=abc (NaN) → 400 (avant : Invalid Date envoyé à la base)', async () => {
    const res = await GET(requeteGet('s-1', '?mois=abc&annee=2026'), params());
    expect(res.status).toBe(400);
    expect(dbMocks.societeFindUnique).not.toHaveBeenCalled();
  });

  it('mois présent sans année → 400 (jamais de mélange avec la période courante)', async () => {
    const res = await GET(requeteGet('s-1', '?mois=5'), params());
    expect(res.status).toBe(400);
  });

  it('sans paramètre → période courante (PDF généré)', async () => {
    const res = await GET(requeteGet('s-1'), params());
    expect(res.status).toBe(200);
    expect(rapportMocks.genererRapportMensuel).toHaveBeenCalledTimes(1);
  });
});

describe('GET /api/entreprises/[id]/rapport — indicateurs réels', () => {
  it('le délai moyen de paiement est calculé sur la période et la société (plus 0)', async () => {
    await GET(requeteGet('s-1', '?mois=3&annee=2026'), params());
    const data = rapportMocks.genererRapportMensuel.mock.calls[0][0];
    expect(data.direction.delaiMoyenGlobal).toBe(12.34);
    // Périmètre correct : la société du rapport + la période du mois demandé
    expect(kpiMocks.getAvgDelaiPaiement).toHaveBeenCalledTimes(1);
    const [plage, societeId] = kpiMocks.getAvgDelaiPaiement.mock.calls[0];
    expect(societeId).toBe('s-1');
    // 1er mars 2026 00:00 Antananarivo = 2026-02-28T21:00Z ; 1er avril = 2026-03-31T21:00Z
    expect(plage.debut.toISOString()).toBe('2026-02-28T21:00:00.000Z');
    expect(plage.fin.toISOString()).toBe('2026-03-31T21:00:00.000Z');
  });

  it('le volume mensuel est rempli avec l\u2019année de CETTE société', async () => {
    await GET(requeteGet('s-1', '?mois=3&annee=2026'), params());
    const data = rapportMocks.genererRapportMensuel.mock.calls[0][0];
    expect(data.volumeMensuel).toHaveLength(3);
    expect(kpiMocks.getMonthlyVolume.mock.calls[0][2]).toBe('s-1');
  });

  it('les appels ANNULE ne consomment pas le budget (règle unique BIZ-6)', async () => {
    await GET(requeteGet('s-1', '?mois=3&annee=2026'), params());
    const data = rapportMocks.genererRapportMensuel.mock.calls[0][0];
    const ligne = data.fondsDisponibles.lignes[0];
    expect(ligne.utilise).toBe(6_000_000); // 4M + 2M — l'annulé (3M) exclu
    expect(ligne.solde).toBe(4_000_000);
    expect(ligne.taux).toBe(60);
    expect(data.fondsDisponibles.totalUtilise).toBe(6_000_000);
  });

  it("l'en-tête du PDF affiche la période et la société", async () => {
    await GET(requeteGet('s-1', '?mois=3&annee=2026'), params());
    const data = rapportMocks.genererRapportMensuel.mock.calls[0][0];
    expect(data.periode).toBe('Mars 2026 — CNAPS');
  });
});
