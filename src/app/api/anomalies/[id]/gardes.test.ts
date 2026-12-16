/**
 * Suivi des anomalies — gardes du PATCH (audit 16/12/2026 §10-§12).
 *
 * Les assertions portent sur les règles critiques du mandat :
 *   • habilitation par service (un service ne traite pas les anomalies d'un autre) ;
 *   • décision de direction réservée à la Direction / l'Administration, avec
 *     justification obligatoire pour un écart ou une dérogation ;
 *   • régularisation uniquement après vérification (A_VALIDER → REGULARISE) ;
 *   • interdictions : référence RD en doublon, montant 0 (jamais remplacé par
 *     zéro), correction de champs sur un dossier clôturé (PAYÉ / REJETÉ) ;
 *   • traçabilité : chaque action écrit un événement du journal.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';

const authMocks = vi.hoisted(() => ({
  checkAuth: vi.fn().mockResolvedValue(null),
}));

const dbMocks = vi.hoisted(() => ({
  anomalieFindUnique: vi.fn(),
  anomalieUpdate: vi.fn().mockResolvedValue({}),
  anomalieEvenementCreate: vi.fn().mockResolvedValue({}),
  dossierUpdate: vi.fn().mockResolvedValue({}),
  dossierFindFirst: vi.fn().mockResolvedValue(null),
  assureFindUnique: vi.fn(),
  gestionnaireFindUnique: vi.fn(),
  justificatifCount: vi.fn().mockResolvedValue(0),
}));

const auditMocks = vi.hoisted(() => ({
  getUserInfoFromRequest: vi.fn(),
  logAuditOperation: vi.fn().mockResolvedValue('op-1'),
}));

vi.mock('@/lib/authorize', () => ({ checkAuth: authMocks.checkAuth }));
vi.mock('@/lib/audit-log', () => ({
  getUserInfoFromRequest: auditMocks.getUserInfoFromRequest,
  logAuditOperation: auditMocks.logAuditOperation,
}));

vi.mock('@/lib/db', () => ({
  db: {
    anomalie: { findUnique: dbMocks.anomalieFindUnique, update: dbMocks.anomalieUpdate },
    anomalieEvenement: { create: dbMocks.anomalieEvenementCreate },
    dossier: { update: dbMocks.dossierUpdate, findFirst: dbMocks.dossierFindFirst },
    assure: { findUnique: dbMocks.assureFindUnique },
    gestionnaire: { findUnique: dbMocks.gestionnaireFindUnique },
    justificatif: { count: dbMocks.justificatifCount },
    // $transaction exécute le callback avec un tx structuré comme Prisma (les
    // tx.* tombent sur les mêmes mocks) et retourne le résultat du callback
    $transaction: (cb: (tx: unknown) => Promise<unknown>) => cb({
      anomalie: { update: dbMocks.anomalieUpdate },
      anomalieEvenement: { create: dbMocks.anomalieEvenementCreate },
      dossier: { update: dbMocks.dossierUpdate, findFirst: dbMocks.dossierFindFirst },
      assure: { findUnique: dbMocks.assureFindUnique },
      gestionnaire: { findUnique: dbMocks.gestionnaireFindUnique },
      justificatif: { count: dbMocks.justificatifCount },
    }),
  },
}));

import { PATCH as patchAnomalie } from './route';

// ─── Helpers ─────────────────────────────────────────────────────────────────

function requete(id: string, body: unknown): NextRequest {
  const r = new Request(`http://localhost/api/anomalies/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  Object.defineProperty(r, 'nextUrl', { value: new URL(`http://localhost/api/anomalies/${id}`) });
  return r as unknown as NextRequest;
}

const DOSSIER = {
  id: 'd-1',
  numeroDossier: 'DOS-2026-0001',
  statut: 'EN_ANALYSE',
  beneficiaire: 'Jean Rakoto',
  assureId: 'a-1',
  nSS: null as string | null,
  historique: '[]',
  societeId: 'soc-1',
  assure: { nom: 'Rakoto', prenom: 'Aline' },
  nombrePiecesDeclare: 3,
  numeroDemande: null as string | null,
  montantISA: null as string | null,
  montantCompta: null as string | null,
  dateRapprochement: null as Date | null,
};

function anomalie(over: Partial<Record<string, unknown>> = {}) {
  return {
    id: 'an-1',
    type: 'BENEF_ABSENT_REFERENTIEL',
    serviceResponsable: 'ACCUEIL',
    priorite: 'MOYENNE',
    detail: 'constat',
    etat: 'A_TRAITER',
    correction: null,
    commentaire: null,
    decisionDirection: null,
    prisEnChargeLe: null,
    dossier: { ...DOSSIER },
    ...over,
  };
}

function retourFin(res: unknown) {
  return { id: 'an-1', evenements: [], ...(res as object) };
}

beforeEach(() => {
  vi.clearAllMocks();
  authMocks.checkAuth.mockResolvedValue(null);
  dbMocks.anomalieUpdate.mockResolvedValue({});
  dbMocks.anomalieEvenementCreate.mockResolvedValue({});
  dbMocks.dossierUpdate.mockResolvedValue({});
  dbMocks.dossierFindFirst.mockResolvedValue(null);
  dbMocks.justificatifCount.mockResolvedValue(0);
});

// ─── Habilitation par service ────────────────────────────────────────────────

describe('PATCH /api/anomalies/[id] — habilitations', () => {
  it('un service ne traite pas les anomalies d\u2019un autre (ACCUEIL sur COMPTABILITE → 403)', async () => {
    auditMocks.getUserInfoFromRequest.mockResolvedValue({ nom: 'Accueil U.', id: 'u-acc', role: 'ACCUEIL' });
    dbMocks.anomalieFindUnique.mockResolvedValue(anomalie({ serviceResponsable: 'COMPTABILITE' }));
    const res = await patchAnomalie(requete('an-1', { action: 'CONFIRMER_LIEN' }), { params: Promise.resolve({ id: 'an-1' }) });
    expect(res.status).toBe(403);
    expect(dbMocks.anomalieEvenementCreate).not.toHaveBeenCalled();
  });

  it('la décision de direction est refusée à l\u2019ACCUEIL même sur sa propre anomalie', async () => {
    auditMocks.getUserInfoFromRequest.mockResolvedValue({ nom: 'Accueil U.', id: 'u-acc', role: 'ACCUEIL' });
    dbMocks.anomalieFindUnique.mockResolvedValue(anomalie({
      type: 'EN_PAIEMENT_SANS_RAPPROCHEMENT',
      serviceResponsable: 'COMPTABILITE',
      dossier: { ...DOSSIER, statut: 'EN_PAIEMENT' },
    }));
    const res = await patchAnomalie(requete('an-1', { action: 'DECISION_DIRECTION', decision: 'DEROGATION_AUTORISEE', justification: 'Autorisée par le directeur général le 16/12' }), { params: Promise.resolve({ id: 'an-1' }) });
    expect(res.status).toBe(403);
  });

  it('la dérogation sans justification est refusée ; avec justification elle est tracée (A_VALIDER)', async () => {
    auditMocks.getUserInfoFromRequest.mockResolvedValue({ nom: 'DG U.', id: 'u-dg', role: 'DIRECTION_GENERALE' });
    const an = anomalie({
      type: 'EN_PAIEMENT_SANS_RAPPROCHEMENT',
      serviceResponsable: 'COMPTABILITE',
      dossier: { ...DOSSIER, statut: 'EN_PAIEMENT' },
    });
    dbMocks.anomalieFindUnique.mockResolvedValue(an);
    const refus = await patchAnomalie(requete('an-1', { action: 'DECISION_DIRECTION', decision: 'DEROGATION_AUTORISEE' }), { params: Promise.resolve({ id: 'an-1' }) });
    expect(refus.status).toBe(400);

    const ok = await patchAnomalie(requete('an-1', { action: 'DECISION_DIRECTION', decision: 'DEROGATION_AUTORISEE', justification: 'Dérogation validée par la direction — arbitrage du 16/12/2026' }), { params: Promise.resolve({ id: 'an-1' }) });
    expect(ok.status).toBe(200);
    expect(dbMocks.anomalieUpdate).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'an-1' },
      data: expect.objectContaining({ derogationParId: 'u-dg', derogationParNom: 'DG U.' }),
    }));
    expect(dbMocks.anomalieEvenementCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ action: 'DECISION_DIRECTION', nouvelEtat: 'A_VALIDER' }),
    }));
  });
});

// ─── Machine d'états ─────────────────────────────────────────────────────────

describe('PATCH /api/anomalies/[id] — machine d\u2019états', () => {
  it('une anomalie clôturée n\u2019admet plus de régularisation (409) mais accepte un commentaire', async () => {
    auditMocks.getUserInfoFromRequest.mockResolvedValue({ nom: 'Admin U.', id: 'u-adm', role: 'ADMINISTRATEUR' });
    dbMocks.anomalieFindUnique.mockResolvedValue(anomalie({ etat: 'REGULARISE' }));
    const refus = await patchAnomalie(requete('an-1', { action: 'CONFIRMER_LIEN' }), { params: Promise.resolve({ id: 'an-1' }) });
    expect(refus.status).toBe(409);

    const com = await patchAnomalie(requete('an-1', { action: 'COMMENTAIRE', commentaire: 'Vérification postérieure' }), { params: Promise.resolve({ id: 'an-1' }) });
    expect(com.status).toBe(200);
  });

  it('la régularisation exige l\u2019étape A_VALIDER (A_TRAITER → VALIDER = 409)', async () => {
    auditMocks.getUserInfoFromRequest.mockResolvedValue({ nom: 'Admin U.', id: 'u-adm', role: 'ADMINISTRATEUR' });
    dbMocks.anomalieFindUnique.mockResolvedValue(anomalie({ etat: 'A_TRAITER' }));
    const res = await patchAnomalie(requete('an-1', { action: 'VALIDER', commentaire: 'Vérifié' }), { params: Promise.resolve({ id: 'an-1' }) });
    expect(res.status).toBe(409);
  });

  it('A_VALIDER → VALIDER pose REGULARISE avec clôture tracée', async () => {
    auditMocks.getUserInfoFromRequest.mockResolvedValue({ nom: 'Admin U.', id: 'u-adm', role: 'ADMINISTRATEUR' });
    dbMocks.anomalieFindUnique.mockResolvedValue(anomalie({ etat: 'A_VALIDER', correction: 'lien confirmé' }));
    const res = await patchAnomalie(requete('an-1', { action: 'VALIDER', commentaire: 'Correction vérifiée' }), { params: Promise.resolve({ id: 'an-1' }) });
    expect(res.status).toBe(200);
    expect(dbMocks.anomalieUpdate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ etat: 'REGULARISE', clotureParId: 'u-adm' }),
    }));
    expect(dbMocks.anomalieEvenementCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ action: 'VALIDER', ancienEtat: 'A_VALIDER', nouvelEtat: 'REGULARISE' }),
    }));
  });
});

// ─── Interdictions du mandat ─────────────────────────────────────────────────

describe('PATCH /api/anomalies/[id] — interdictions', () => {
  it('une référence RD en doublon est refusée (409), aucune écriture', async () => {
    auditMocks.getUserInfoFromRequest.mockResolvedValue({ nom: 'Accueil U.', id: 'u-acc', role: 'ACCUEIL' });
    dbMocks.anomalieFindUnique.mockResolvedValue(anomalie({ type: 'DEMANDE_RD_MANQUANTE', dossier: { ...DOSSIER, categorieDossier: 'REMBOURSEMENT_ASSURE' } }));
    dbMocks.dossierFindFirst.mockResolvedValue({ numeroDossier: 'DOS-2026-0099' });
    const res = await patchAnomalie(requete('an-1', { action: 'SAISIR_REFERENCE_RD', numeroDemande: 'RD-2026-001' }), { params: Promise.resolve({ id: 'an-1' }) });
    expect(res.status).toBe(409);
    expect(dbMocks.dossierUpdate).not.toHaveBeenCalled();
  });

  it('un montant d\u2019import à 0 est refusé (jamais remplacé par zéro)', async () => {
    auditMocks.getUserInfoFromRequest.mockResolvedValue({ nom: 'Compta U.', id: 'u-cmp', role: 'COMPTABILITE' });
    dbMocks.anomalieFindUnique.mockResolvedValue(anomalie({ type: 'SOURCE_ISA_SANS_MONTANT', serviceResponsable: 'COMPTABILITE' }));
    const res = await patchAnomalie(requete('an-1', { action: 'SAISIR_MONTANT_IMPORT', montant: 0, commentaire: 'extrait ISA du 03/2026' }), { params: Promise.resolve({ id: 'an-1' }) });
    expect(res.status).toBe(400);
    expect(dbMocks.dossierUpdate).not.toHaveBeenCalled();
  });

  it('un montant sans source documentaire est refusé (≥ 10 caractères)', async () => {
    auditMocks.getUserInfoFromRequest.mockResolvedValue({ nom: 'Compta U.', id: 'u-cmp', role: 'COMPTABILITE' });
    dbMocks.anomalieFindUnique.mockResolvedValue(anomalie({ type: 'SOURCE_SAGE_SANS_MONTANT', serviceResponsable: 'COMPTABILITE' }));
    const res = await patchAnomalie(requete('an-1', { action: 'SAISIR_MONTANT_IMPORT', montant: 500000 }), { params: Promise.resolve({ id: 'an-1' }) });
    expect(res.status).toBe(400);
  });

  it('aucune correction de champ sur un dossier PAYÉ (403) — divergence confirmée sans modification', async () => {
    auditMocks.getUserInfoFromRequest.mockResolvedValue({ nom: 'Compta U.', id: 'u-cmp', role: 'COMPTABILITE' });
    dbMocks.anomalieFindUnique.mockResolvedValue(anomalie({
      type: 'PAYE_VALIDE_DIVERGENTS',
      serviceResponsable: 'COMPTABILITE',
      dossier: { ...DOSSIER, statut: 'PAYE' },
    }));
    // CONFIRMER_PAIEMENT (sans modification de dossier) est permis
    const ok = await patchAnomalie(requete('an-1', { action: 'CONFIRMER_PAIEMENT', commentaire: 'Règlement partiel confirmé par le bordereau SAGE' }), { params: Promise.resolve({ id: 'an-1' }) });
    expect(ok.status).toBe(200);
    // mais une correction de champ sur le même dossier clôturé est refusée
    dbMocks.anomalieFindUnique.mockResolvedValue(anomalie({ type: 'BENEF_ABSENT_REFERENTIEL', dossier: { ...DOSSIER, statut: 'PAYE' } }));
    const refus = await patchAnomalie(requete('an-1', { action: 'CORRIGER_NOM_SAI', beneficiaire: 'Autre Nom' }), { params: Promise.resolve({ id: 'an-1' }) });
    expect(refus.status).toBe(403);
    expect(dbMocks.dossierUpdate).not.toHaveBeenCalled();
  });
});

// ─── Corrections et traçabilité ──────────────────────────────────────────────

describe('PATCH /api/anomalies/[id] — corrections tracées', () => {
  it('CONFIRMER_LIEN : pose A_VALIDER + événement de journal (aucune écriture dossier)', async () => {
    auditMocks.getUserInfoFromRequest.mockResolvedValue({ nom: 'Accueil U.', id: 'u-acc', role: 'ACCUEIL' });
    dbMocks.anomalieFindUnique.mockResolvedValue(anomalie());
    const res = await patchAnomalie(requete('an-1', { action: 'CONFIRMER_LIEN' }), { params: Promise.resolve({ id: 'an-1' }) });
    expect(res.status).toBe(200);
    expect(dbMocks.dossierUpdate).not.toHaveBeenCalled();
    expect(dbMocks.anomalieUpdate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ etat: 'A_VALIDER' }),
    }));
    expect(dbMocks.anomalieEvenementCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ anomalieId: 'an-1', action: 'CONFIRMER_LIEN', utilisateurNom: 'Accueil U.', roleUtilisateur: 'ACCUEIL' }),
    }));
  });

  it('SAISIR_REFERENCE_RD valide : écrit la référence + événement historique du dossier (append)', async () => {
    auditMocks.getUserInfoFromRequest.mockResolvedValue({ nom: 'Accueil U.', id: 'u-acc', role: 'ACCUEIL' });
    dbMocks.anomalieFindUnique.mockResolvedValue(anomalie({ type: 'DEMANDE_RD_MANQUANTE', dossier: { ...DOSSIER, categorieDossier: 'REMBOURSEMENT_ASSURE' } }));
    const res = await patchAnomalie(requete('an-1', { action: 'SAISIR_REFERENCE_RD', numeroDemande: 'RD-2026-042' }), { params: Promise.resolve({ id: 'an-1' }) });
    expect(res.status).toBe(200);
    expect(dbMocks.dossierUpdate).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'd-1' },
      data: expect.objectContaining({ numeroDemande: 'RD-2026-042' }),
    }));
    // L'historique du dossier reçoit l'événement de la correction (append)
    const appelHisto = dbMocks.dossierUpdate.mock.calls.find((c) => (c[0]?.data as { historique?: string })?.historique);
    expect(appelHisto).toBeDefined();
    const hist = JSON.parse((appelHisto![0].data as { historique: string }).historique);
    expect(hist).toHaveLength(1);
    expect(hist[0].commentaire).toContain('RD-2026-042');
  });

  it('EVALUER_PIECES ne crée jamais de justificatif : compte les pièces réelles', async () => {
    auditMocks.getUserInfoFromRequest.mockResolvedValue({ nom: 'Accueil U.', id: 'u-acc', role: 'ACCUEIL' });
    dbMocks.anomalieFindUnique.mockResolvedValue(anomalie({ type: 'PIECES_DECLAREES_ABSENTES' }));
    const res = await patchAnomalie(requete('an-1', { action: 'EVALUER_PIECES' }), { params: Promise.resolve({ id: 'an-1' }) });
    expect(res.status).toBe(200);
    expect(dbMocks.justificatifCount).toHaveBeenCalledWith({ where: { dossierId: 'd-1' } });
    // aucune écriture de dossier (aucune pièce fabriquée)
    expect(dbMocks.dossierUpdate).not.toHaveBeenCalled();
  });
});
