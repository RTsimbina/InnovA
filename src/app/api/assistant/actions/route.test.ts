// ─── Tests des actions assistées (§2.F + §6 « Tests de confirmation ») ───────
//
// Principe vérifié : l'IA PRÉPARE des brouillons — la route ne contient
// AUCUNE écriture métier (le mock db n'expose même pas de create/update/
// delete sur Dossier) ; la confirmation humaine est explicite dans la
// réponse ; les contrôles de périmètre restent serveur.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';

const jwtMocks = vi.hoisted(() => ({ getToken: vi.fn() }));
const revocationMocks = vi.hoisted(() => ({ verifierSessionUtilisateur: vi.fn() }));
const engineMocks = vi.hoisted(() => ({ executerQuestion: vi.fn() }));
const serviceMocks = vi.hoisted(() => ({ perimetreDuContexte: vi.fn() }));
const scopeMocks = vi.hoisted(() => ({
  scopeAssure: vi.fn().mockResolvedValue({ ids: ['a1'], societeId: null }),
  scopeSociete: vi.fn().mockReturnValue('soc-A'),
  scopePrestataire: vi.fn().mockReturnValue('p1'),
}));
const dbMocks = vi.hoisted(() => ({
  dossier: {
    // AUCUN create/update/delete : structurellement impossible d'écrire
    findFirst: vi.fn(),
    findMany: vi.fn().mockResolvedValue([]),
  },
  gestionnaire: { findMany: vi.fn().mockResolvedValue([]) },
  etapeTraitement: { groupBy: vi.fn().mockResolvedValue([]) },
}));

vi.mock('next-auth/jwt', () => ({ getToken: jwtMocks.getToken }));
vi.mock('@/lib/session-revocation', () => ({ verifierSessionUtilisateur: revocationMocks.verifierSessionUtilisateur }));
vi.mock('@/lib/assistant/engine', () => ({ executerQuestion: engineMocks.executerQuestion }));
vi.mock('@/lib/assistant/questions/service', () => ({ perimetreDuContexte: serviceMocks.perimetreDuContexte }));
vi.mock('@/lib/assistant/questions/scope', () => scopeMocks);
vi.mock('@/lib/db', () => ({ db: dbMocks }));

import { POST } from './route';
import { AssistantError } from '@/lib/assistant/types';

function requetePost(body: unknown): NextRequest {
  return new Request('http://localhost/api/assistant/actions', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }) as unknown as NextRequest;
}

const RESULTAT = {
  questionId: 'DG_DOSSIERS_OUVERTS', question: 'Combien de dossiers sont actuellement ouverts ?',
  type: 'NOMBRE' as const, titre: 'Dossiers ouverts', synthese: '12 dossier(s) en cours.',
  valeur: 12, date: '2026-12-24T00:00:00.000Z',
};

beforeEach(() => {
  vi.clearAllMocks();
  jwtMocks.getToken.mockResolvedValue({ id: 'u-dg', role: 'DIRECTION_GENERALE', nom: 'DG', email: 'dg@x.mg', sessionVersion: 1 });
  revocationMocks.verifierSessionUtilisateur.mockResolvedValue({ ok: true });
  serviceMocks.perimetreDuContexte.mockResolvedValue(null);
});

describe('POST /api/assistant/actions — brouillon de rapport', () => {
  it('génère un brouillon SANS écriture, avec confirmation humaine explicite', async () => {
    engineMocks.executerQuestion.mockResolvedValue(RESULTAT);
    const res = await POST(requetePost({ type: 'rapport', questionId: 'DG_DOSSIERS_OUVERTS' }));
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.type).toBe('rapport');
    expect(data.brouillon).toContain('RAPPORT');
    expect(data.brouillon).toContain('12');
    expect(data.brouillon).toContain('question DG_DOSSIERS_OUVERTS');
    expect(data.brouillon).toContain('valider par un humain');
    expect(data.confirmationHumaineRequise).toBe(true);
    expect(data.source.questionId).toBe('DG_DOSSIERS_OUVERTS');
  });

  it('question hors rôle → 403 (même chaîne de sécurité que le moteur)', async () => {
    engineMocks.executerQuestion.mockRejectedValue(new AssistantError('Accès refusé.', 403));
    const res = await POST(requetePost({ type: 'rapport', questionId: 'ADMIN_UTILISATEURS_ACTIFS' }));
    expect(res.status).toBe(403);
  });
});

describe('POST /api/assistant/actions — proposition d\u2019affectation (RS uniquement)', () => {
  it('rôle non-RS → 403', async () => {
    const res = await POST(requetePost({ type: 'affectation' }));
    expect(res.status).toBe(403);
  });

  it('RS sans service résoluble → 403 fail-closed', async () => {
    jwtMocks.getToken.mockResolvedValue({ id: 'u-rs', role: 'RESPONSABLE_SERVICE', nom: 'RS', email: 'rs@x.mg', sessionVersion: 1 });
    serviceMocks.perimetreDuContexte.mockResolvedValue(null);
    const res = await POST(requetePost({ type: 'affectation' }));
    expect(res.status).toBe(403);
  });

  it('RS avec périmètre : répartition déterministe par charge, sans écriture', async () => {
    jwtMocks.getToken.mockResolvedValue({ id: 'u-rs', role: 'RESPONSABLE_SERVICE', nom: 'RS', email: 'rs@x.mg', sessionVersion: 1 });
    serviceMocks.perimetreDuContexte.mockResolvedValue({
      service: 'TECHNIQUE', roleCollaborateurs: 'TECHNIQUE',
      statuts: ['VALIDE', 'RETOURNE_GESTIONNAIRE'],
      champGestionnaire: 'gestionnaireTechniqueId', retours: ['RETOURNE_GESTIONNAIRE'],
    });
    dbMocks.dossier.findMany.mockResolvedValue([
      { id: 'd1', numeroDossier: '2026-0001', statut: 'VALIDE', dateReception: new Date('2026-12-01') },
      { id: 'd2', numeroDossier: '2026-0002', statut: 'VALIDE', dateReception: new Date('2026-12-02') },
    ]);
    dbMocks.gestionnaire.findMany.mockResolvedValue([{ id: 'g1', nom: 'Collaborateur A' }, { id: 'g2', nom: 'Collaborateur B' }]);
    dbMocks.etapeTraitement.groupBy.mockResolvedValue([{ gestionnaireId: 'g1', _count: { gestionnaireId: 3 } }]);
    const res = await POST(requetePost({ type: 'affectation' }));
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.propositions).toHaveLength(2);
    // g1 a 3 étapes ouvertes, g2 en a 0 → le plus ancien va à g2 (le moins chargé)
    expect(data.propositions[0].collaborateur).toBe('Collaborateur B');
    expect(data.propositions[1].collaborateur).toBe('Collaborateur A');
    expect(data.confirmationHumaineRequise).toBe(true);
    expect(data.brouillon).toContain('interface de dispatch');
  });

  it('aucun dossier sans gestionnaire → réponse vide positive', async () => {
    jwtMocks.getToken.mockResolvedValue({ id: 'u-rs', role: 'RESPONSABLE_SERVICE', nom: 'RS', email: 'rs@x.mg', sessionVersion: 1 });
    serviceMocks.perimetreDuContexte.mockResolvedValue({
      service: 'ACCUEIL', roleCollaborateurs: 'ACCUEIL', statuts: ['RECU'],
      champGestionnaire: 'gestionnaireAccueilId', retours: [],
    });
    dbMocks.dossier.findMany.mockResolvedValue([]);
    const res = await POST(requetePost({ type: 'affectation' }));
    const data = await res.json();
    expect(data.propositions).toEqual([]);
    expect(data.brouillon).toContain('Aucun dossier');
  });
});

describe('POST /api/assistant/actions — brouillon de commentaire (périmètre dossier)', () => {
  it('dossier hors périmètre → 403 (aucun indice d\u2019existence)', async () => {
    dbMocks.dossier.findFirst.mockResolvedValue(null);
    const res = await POST(requetePost({ type: 'commentaire', dossierId: 'd-autre-societe' }));
    expect(res.status).toBe(403);
    expect(dbMocks.dossier.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: 'd-autre-societe' }) })
    );
  });

  it('dossier du périmètre (CONTACT_ENTREPRISE) → brouillon avec étapes humaines', async () => {
    jwtMocks.getToken.mockResolvedValue({ id: 'u-ent', role: 'CONTACT_ENTREPRISE', nom: 'ENT', email: 'e@x.mg', societeId: 'soc-A', sessionVersion: 1 });
    dbMocks.dossier.findFirst.mockResolvedValue({
      id: 'd1', numeroDossier: '2026-0042', statut: 'EN_ANALYSE', dateReception: new Date('2026-12-10'),
    });
    const res = await POST(requetePost({ type: 'commentaire', dossierId: 'd1' }));
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.brouillon).toContain('2026-0042');
    expect(data.brouillon).toContain('En analyse');
    expect(data.confirmationHumaineRequise).toBe(true);
    expect(data.etapeHumaine).toContain('Ouvrir le dossier');
    // Le scope societe a bien été appliqué au where (isolation)
    expect(dbMocks.dossier.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ societeId: 'soc-A' }) })
    );
  });
});
