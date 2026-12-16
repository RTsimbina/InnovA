/**
 * Arbitrage direction 16/12/2026 (option B — dérogation encadrée) : liste
 * d'attente de rapprochement — GET /api/comptabilite/rapprochement/attente.
 *
 * Dossiers EN_PAIEMENT / PAYE sans AUCUNE ligne de rapprochement CONFIRMÉ =
 * dossiers dérogés, à rattraper. La justification de dérogation provient de
 * l'entrée historique « DÉROGATION » du dossier (historique append-only).
 * Rôles : COMPTABILITE / ADMINISTRATEUR / DIRECTION_GENERALE uniquement.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';

const dbMocks = vi.hoisted(() => ({
  dossierFindMany: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  db: {
    dossier: { findMany: dbMocks.dossierFindMany },
  },
}));

vi.mock('@/lib/authorize', () => ({
  checkAuth: vi.fn().mockResolvedValue(null),
}));

import { GET } from './route';

function requeteGet(role: string): NextRequest {
  const r = new Request('http://localhost/api/comptabilite/rapprochement/attente', {
    headers: { 'x-user-role': role, 'x-user-id': 'u-1' },
  });
  return r as unknown as NextRequest;
}

const HISTORIQUE_DEROGATION = JSON.stringify([
  { date: '2026-05-10T08:00:00.000Z', statut: 'EN_COMPTABILITE', commentaire: 'Transmission comptabilité' },
  {
    date: '2026-12-16T09:30:00.000Z',
    statut: 'EN_PAIEMENT',
    commentaire: 'EN_PAIEMENT — DÉROGATION SANS rapprochement confirmé (arbitrage direction 16/12/2026) — justification : Imports ISA en retard — paiement urgent assumé, rattrapage planifié.',
  },
]);

describe('Liste d\u2019attente de rapprochement (dossiers dérogés)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('COMPTABILITE voit les dossiers dérogés avec leur justification tracée', async () => {
    dbMocks.dossierFindMany.mockResolvedValue([
      {
        id: 'd-1', numeroDossier: 'DOS-2026-0042', statut: 'EN_PAIEMENT',
        beneficiaire: 'Rakoto Jean', montantReclame: 480000, montantEligible: 480000,
        montantISA: null, montantCompta: null, historique: HISTORIQUE_DEROGATION,
        societe: { nom: 'SANLAM' }, prestataire: { nom: 'Clinique Fianarantsoa' },
      },
    ]);

    const res = await GET(requeteGet('COMPTABILITE'));

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.total).toBe(1);
    const ligne = body.attente[0];
    expect(ligne.numeroDossier).toBe('DOS-2026-0042');
    expect(ligne.societe).toBe('SANLAM');
    expect(ligne.prestataire).toBe('Clinique Fianarantsoa');
    expect(ligne.dateDerogation).toBe('2026-12-16T09:30:00.000Z');
    expect(ligne.justificationDerogation).toContain('DÉROGATION SANS rapprochement confirmé');
    // La requête cible exactement les dossiers EN_PAIEMENT/PAYE sans rapprochement CONFIRMÉ
    const where = dbMocks.dossierFindMany.mock.calls[0][0].where;
    expect(where.statut.in).toEqual(['EN_PAIEMENT', 'PAYE']);
    expect(where.rapprochements.none).toMatchObject({ statutRapprochement: 'CONFIRME' });
  });

  it('un dossier dérogé SANS entrée dérogation connue reste en liste avec justification null (cas vénérable)', async () => {
    dbMocks.dossierFindMany.mockResolvedValue([
      {
        id: 'd-2', numeroDossier: 'DOS-2026-0007', statut: 'PAYE',
        beneficiaire: 'Ravao Marie', montantReclame: 120000, montantEligible: null,
        montantISA: null, montantCompta: null,
        historique: JSON.stringify([
          { date: '2026-01-05T10:00:00.000Z', statut: 'EN_PAIEMENT', commentaire: 'Changement de statut' },
        ]),
        societe: { nom: 'ALLIANZ' }, prestataire: null,
      },
    ]);

    const res = await GET(requeteGet('DIRECTION_GENERALE'));

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.total).toBe(1);
    expect(body.attente[0].justificationDerogation).toBeNull();
    expect(body.attente[0].dateDerogation).toBeNull();
  });

  it('TECHNIQUE et SANTE sont refusés (403) — surveillance réservée', async () => {
    for (const role of ['TECHNIQUE', 'SANTE', 'ACCUEIL']) {
      const res = await GET(requeteGet(role));
      expect(res.status).toBe(403);
      const body = await res.json();
      expect(body.erreur).toContain("liste d'attente");
    }
    expect(dbMocks.dossierFindMany).not.toHaveBeenCalled();
  });
});
