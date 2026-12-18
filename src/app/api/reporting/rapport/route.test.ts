/**
 * AUDIT REPORTING 2026-12 — tests de la route /api/reporting/rapport (GET).
 *
 * Problèmes corrigés et verrouillés ici :
 *   - le GET IGNORAIT mois/annee passés par la vue (PDF toujours sur le mois
 *     courant) → désormais honorés et validés ;
 *   - le filtre « Entreprise » de la vue était décoratif → societeId filtre
 *     appels de fonds et contrats ;
 *   - le PDF ne contenait ni les appels de fonds ni les fonds disponibles →
 *     ReportData enrichis, calculés avec la RÈGLE UNIQUE budget-contrats.ts
 *     (appels ANNULE exclus — même règle que les tableaux et le plafond) ;
 *   - le délai moyen était calculé sur toute l'historique → filtré sur la
 *     MÊME période que les autres indicateurs (bornes Antananarivo UTC+3).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';
import { Decimal } from '@/lib/money';

// ─── Mocks (hoistés) ─────────────────────────────────────────────────────────

const dbMocks = vi.hoisted(() => ({
  appelFindMany: vi.fn(),
  contratFindMany: vi.fn(),
  societeFindUnique: vi.fn(),
}));

const kpiMocks = vi.hoisted(() => ({
  getStatutCounts: vi.fn().mockResolvedValue({ RECU: 3, VALIDE: 4, PAYE: 2, REJETE: 1 }),
  getTotalSums: vi.fn().mockResolvedValue({ total: 10, montantReclame: 5_000_000, montantPaye: 3_000_000, montantValide: 4_000_000 }),
  getSocieteBreakdown: vi.fn().mockResolvedValue([]),
  getMonthlyVolume: vi.fn().mockResolvedValue([]),
  getAvgDelaiPaiement: vi.fn().mockResolvedValue(7.5),
}));

const rapportMocks = vi.hoisted(() => ({
  genererRapportMensuel: vi.fn().mockResolvedValue(Buffer.from('%PDF-1.4 test')),
}));

vi.mock('@/lib/db', () => ({
  db: {
    appelDeFonds: { findMany: dbMocks.appelFindMany },
    contrat: { findMany: dbMocks.contratFindMany },
    societe: { findUnique: dbMocks.societeFindUnique },
  },
}));

vi.mock('@/lib/kpi-queries', () => ({
  getStatutCounts: kpiMocks.getStatutCounts,
  getTotalSums: kpiMocks.getTotalSums,
  getSocieteBreakdown: kpiMocks.getSocieteBreakdown,
  getMonthlyVolume: kpiMocks.getMonthlyVolume,
  getAvgDelaiPaiement: kpiMocks.getAvgDelaiPaiement,
  round2: (n: number | null | undefined) => n == null ? 0 : Math.round(n * 100) / 100,
}));

vi.mock('@/lib/generate-report', () => ({
  genererRapportMensuel: rapportMocks.genererRapportMensuel,
}));

vi.mock('@/lib/authorize', () => ({
  checkAuth: vi.fn().mockResolvedValue(null),
}));

vi.mock('@/lib/mail', () => ({
  envoyerCourriel: vi.fn().mockResolvedValue({ accepte: false, motif: 'non testé' }),
}));

import { GET, POST } from './route';

function requeteGet(query = ''): NextRequest {
  const r = new Request(`http://localhost/api/reporting/rapport${query}`, {
    headers: {
      // Rôle interne simulé (le middleware injecte x-user-role depuis le JWT).
      // La garde fail-closed refuse PRESTATAIRE / rôle inconnu / externe sans
      // société (audit 2026-12).
      'x-user-role': 'ADMINISTRATEUR',
    },
  });
  Object.defineProperty(r, 'nextUrl', { value: new URL(`http://localhost/api/reporting/rapport${query}`) });
  return r as unknown as NextRequest;
}

function requetePost(body: unknown, role = 'ADMINISTRATEUR'): NextRequest {
  const r = new Request('http://localhost/api/reporting/rapport', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-user-role': role },
    body: JSON.stringify(body),
  });
  Object.defineProperty(r, 'nextUrl', { value: new URL('http://localhost/api/reporting/rapport') });
  return r as unknown as NextRequest;
}

// Données réalistes : un contrat de 10 MAr avec 3 appels dont un annulé.
const APPELS = [
  { id: 'a1', montant: new Decimal(5_000_000), statut: 'EN_ATTENTE', dateAppel: new Date('2026-03-05T10:00:00Z'), observations: null, reference: null, contrat: { reference: 'CTR-001', societe: { nom: 'CNAPS' } } },
  { id: 'a2', montant: new Decimal(3_000_000), statut: 'REGLE', dateAppel: new Date('2026-03-12T10:00:00Z'), observations: null, reference: null, contrat: { reference: 'CTR-001', societe: { nom: 'CNAPS' } } },
  { id: 'a3', montant: new Decimal(4_000_000), statut: 'ANNULE', dateAppel: new Date('2026-03-20T10:00:00Z'), observations: null, reference: null, contrat: { reference: 'CTR-001', societe: { nom: 'CNAPS' } } },
];

const CONTRATS = [
  {
    budgetAnnuel: new Decimal(10_000_000),
    reference: 'CTR-001',
    statut: 'ACTIF',
    societe: { nom: 'CNAPS' },
    appelsDeFonds: [
      { montant: new Decimal(5_000_000), statut: 'EN_ATTENTE' },
      { montant: new Decimal(3_000_000), statut: 'REGLE' },
      { montant: new Decimal(4_000_000), statut: 'ANNULE' },
    ],
  },
  {
    budgetAnnuel: new Decimal(6_000_000),
    reference: 'CTR-002',
    statut: 'ACTIF',
    societe: { nom: 'MNS' },
    appelsDeFonds: [{ montant: new Decimal(6_000_000), statut: 'REGLE' }],
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  dbMocks.appelFindMany.mockResolvedValue(APPELS);
  dbMocks.contratFindMany.mockResolvedValue(CONTRATS);
  dbMocks.societeFindUnique.mockResolvedValue({ nom: 'CNAPS' });
});

describe('GET /api/reporting/rapport — période honorée', () => {
  it('mois/annee passés par la vue sont utilisés (plus le mois courant imposé)', async () => {
    const res = await GET(requeteGet('?mois=3&annee=2026'));
    expect(res.status).toBe(200);
    const data = rapportMocks.genererRapportMensuel.mock.calls[0][0];
    expect(data.periode).toBe('Mars 2026');
  });

  it('sans paramètre : le mois courant est utilisé', async () => {
    const maintenant = new Date();
    await GET(requeteGet());
    const data = rapportMocks.genererRapportMensuel.mock.calls[0][0];
    const NOMS = ['Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin', 'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre'];
    expect(data.periode).toBe(`${NOMS[maintenant.getMonth()]} ${maintenant.getFullYear()}`);
  });

  it('mois invalide → 400 (aucun PDF trompeur)', async () => {
    const res = await GET(requeteGet('?mois=13&annee=2026'));
    expect(res.status).toBe(400);
    expect(rapportMocks.genererRapportMensuel).not.toHaveBeenCalled();
  });

  it('le délai moyen est filtré sur la MÊME période (bornes Antananarivo UTC+3)', async () => {
    await GET(requeteGet('?mois=3&annee=2026'));
    const plage = kpiMocks.getAvgDelaiPaiement.mock.calls[0][0];
    // 1er mars 2026 00:00 Antananarivo = 2026-02-28T21:00:00Z
    expect(plage.debut.toISOString()).toBe('2026-02-28T21:00:00.000Z');
    // 1er avril 2026 00:00 Antananarivo = 2026-03-31T21:00:00Z
    expect(plage.fin.toISOString()).toBe('2026-03-31T21:00:00.000Z');
  });
});

describe('GET /api/reporting/rapport — filtre entreprise appliqué', () => {
  it('societeId filtre les appels de fonds ET les contrats', async () => {
    await GET(requeteGet('?mois=3&annee=2026&societeId=s-1'));
    expect(dbMocks.appelFindMany.mock.calls[0][0].where.contrat).toEqual({ societeId: 's-1' });
    expect(dbMocks.contratFindMany.mock.calls[0][0].where).toEqual({ societeId: 's-1' });
  });

  it('sans filtre : tous les appels et tous les contrats', async () => {
    await GET(requeteGet('?mois=3&annee=2026'));
    expect(dbMocks.appelFindMany.mock.calls[0][0].where.contrat).toBeUndefined();
    expect(dbMocks.contratFindMany.mock.calls[0][0].where).toEqual({});
  });
});

describe('GET /api/reporting/rapport — appels de fonds et fonds disponibles', () => {
  it('résumé des appels du mois par statut (même découpage que les tableaux)', async () => {
    await GET(requeteGet('?mois=3&annee=2026'));
    const data = rapportMocks.genererRapportMensuel.mock.calls[0][0];
    expect(data.appelsDeFonds.total).toBe(3);
    expect(data.appelsDeFonds.nombreRegles).toBe(1);
    expect(data.appelsDeFonds.montantRegles).toBe(3_000_000);
    expect(data.appelsDeFonds.nombreEnAttente).toBe(1);
    expect(data.appelsDeFonds.montantEnAttente).toBe(5_000_000);
    expect(data.appelsDeFonds.nombreAnnules).toBe(1);
    expect(data.appelsDeFonds.lignes).toHaveLength(3);
  });

  it('fonds disponibles : RÈGLE UNIQUE — les appels ANNULE ne consomment pas (BIZ-6)', async () => {
    await GET(requeteGet('?mois=3&annee=2026'));
    const data = rapportMocks.genererRapportMensuel.mock.calls[0][0];
    const ctr1 = data.fondsDisponibles.lignes.find((l) => l.reference === 'CTR-001');
    expect(ctr1.utilise).toBe(8_000_000); // 5M + 3M, l'annulé (4M) est exclu
    expect(ctr1.solde).toBe(2_000_000);
    expect(ctr1.taux).toBe(80);
    // Totaux : CTR-001 (budget 10M, utilisé 8M, solde 2M) + CTR-002 (6M/6M/0)
    expect(data.fondsDisponibles.totalBudget).toBe(16_000_000);
    expect(data.fondsDisponibles.totalUtilise).toBe(14_000_000);
    expect(data.fondsDisponibles.totalSolde).toBe(2_000_000);
  });

  it('le PDF généré couvre la même période que les indicateurs (cohérence)', async () => {
    await GET(requeteGet('?mois=3&annee=2026&societeId=s-1'));
    const data = rapportMocks.genererRapportMensuel.mock.calls[0][0];
    // Les appels et les contrats fournis au PDF proviennent de requêtes
    // filtrées sur la période et la société — le PDF ne peut pas diverger.
    expect(data.periode).toBe('Mars 2026 — CNAPS');
    expect(dbMocks.appelFindMany.mock.calls[0][0].where.dateAppel).toBeDefined();
  });
});

describe('GET /api/reporting/rapport — périmètre société harmonisé (audit 2026-12)', () => {
  it('le volume mensuel EST filtré sur la société sélectionnée', async () => {
    await GET(requeteGet('?mois=3&annee=2026&societeId=s-1'));
    expect(kpiMocks.getMonthlyVolume.mock.calls[0][2]).toBe('s-1');
    // Sans filtre : toutes les sociétés
    await GET(requeteGet('?mois=3&annee=2026'));
    expect(kpiMocks.getMonthlyVolume.mock.calls[1][2]).toBeUndefined();
  });

  it('le délai moyen EST filtré sur la société sélectionnée (avant : global)', async () => {
    await GET(requeteGet('?mois=3&annee=2026&societeId=s-1'));
    expect(kpiMocks.getAvgDelaiPaiement.mock.calls[0][1]).toBe('s-1');
    // La plage reste identique à celle des autres indicateurs (bornes Antananarivo)
    expect(kpiMocks.getAvgDelaiPaiement.mock.calls[0][0].debut.toISOString()).toBe('2026-02-28T21:00:00.000Z');
  });

  it("l'en-tête du PDF affiche la société filtrée (« Période : Mars 2026 — CNAPS »)", async () => {
    await GET(requeteGet('?mois=3&annee=2026&societeId=s-1'));
    const data = rapportMocks.genererRapportMensuel.mock.calls[0][0];
    expect(data.periode).toBe('Mars 2026 — CNAPS');
  });
});

describe('GET /api/reporting/rapport — garde fail-closed (défense en profondeur)', () => {
  it('PRESTATAIRE → 403 (aucun PDF généré)', async () => {
    const r = new Request('http://localhost/api/reporting/rapport?mois=3&annee=2026', {
      headers: { 'x-user-role': 'PRESTATAIRE' },
    });
    Object.defineProperty(r, 'nextUrl', { value: new URL('http://localhost/api/reporting/rapport?mois=3&annee=2026') });
    const res = await GET(r as unknown as NextRequest);
    expect(res.status).toBe(403);
    expect(rapportMocks.genererRapportMensuel).not.toHaveBeenCalled();
  });

  it('rôle inconnu → 403 (fail-closed par défaut)', async () => {
    const r = new Request('http://localhost/api/reporting/rapport', {
      headers: { 'x-user-role': 'ROLE_INVENTE' },
    });
    Object.defineProperty(r, 'nextUrl', { value: new URL('http://localhost/api/reporting/rapport') });
    const res = await GET(r as unknown as NextRequest);
    expect(res.status).toBe(403);
  });
});

describe('POST /api/reporting/rapport — filtre entreprise honoré + garde', () => {
  it('societeId du corps est transmis au PDF (rapport envoyé = rapport téléchargé)', async () => {
    const res = await POST(requetePost({ mois: 3, annee: 2026, societeId: 's-1' }));
    expect(res.status).toBe(200);
    // Le PDF a été construit avec le filtre entreprise (contrats filtrés).
    expect(dbMocks.contratFindMany.mock.calls[0][0].where).toEqual({ societeId: 's-1' });
  });

  it('PRESTATAIRE → 403, aucune génération ni envoi', async () => {
    const res = await POST(requetePost({ mois: 3, annee: 2026 }, 'PRESTATAIRE'));
    expect(res.status).toBe(403);
    expect(rapportMocks.genererRapportMensuel).not.toHaveBeenCalled();
  });

  it('mois invalide dans le corps → 400 (schéma Zod)', async () => {
    const res = await POST(requetePost({ mois: 13, annee: 2026 }));
    expect(res.status).toBe(400);
  });
});
