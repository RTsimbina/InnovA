/**
 * CIRCUIT CIBLE — Gardes serveur du PATCH /api/dossiers/[id] (voie unique de
 * transition) : rapprochement obligatoire pour EN_PAIEMENT, preuve de paiement
 * pour PAYE, priorité par rôle, exclusion partielle/totale avec montant
 * restant éligible CALCULÉ côté serveur.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';
import { Prisma } from '@prisma/client';

// ─── Mocks (hoistés) ─────────────────────────────────────────────────────────

const txMocks = vi.hoisted(() => ({
  queryRaw: vi.fn().mockResolvedValue([]),
  baremeFindFirst: vi.fn().mockResolvedValue(null),
  dossierFindMany: vi.fn().mockResolvedValue([]),
  dossierUpdate: vi.fn(),
  etapeFindMany: vi.fn().mockResolvedValue([]),
  etapeUpdate: vi.fn().mockResolvedValue({}),
  etapeCreate: vi.fn().mockResolvedValue({}),
}));

const dbMocks = vi.hoisted(() => ({
  dossierFindUnique: vi.fn(),
  transaction: vi.fn(),
  rapprochementFindFirst: vi.fn(),
}));

const plafondMocks = vi.hoisted(() => ({
  verifierPlafondAnnuel: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  db: {
    dossier: { findUnique: dbMocks.dossierFindUnique },
    $transaction: dbMocks.transaction,
    rapprochementLigne: { findFirst: dbMocks.rapprochementFindFirst },
  },
}));

vi.mock('@/lib/plafond-check', async (importOriginal) => ({
  ...(await importOriginal()),
  verifierPlafondAnnuel: plafondMocks.verifierPlafondAnnuel,
  fenetreAnnuelle: vi.fn().mockReturnValue({ debut: new Date('2026-01-01'), fin: new Date('2026-12-31') }),
}));

vi.mock('@/lib/authorize', () => ({
  checkAuth: vi.fn().mockResolvedValue(null),
}));

vi.mock('@/lib/audit-log', () => ({
  logAuditOperation: vi.fn().mockResolvedValue(null),
  getUserInfoFromRequest: vi.fn().mockResolvedValue({ nom: 'Test', id: 'u-1' }),
}));

vi.mock('@/lib/kpi-etapes', () => ({
  synchroniserEtapes: vi.fn().mockResolvedValue(null),
  synchroniserEtapeControleMedical: vi.fn().mockResolvedValue(null),
}));

vi.mock('@/lib/baremes-validite', () => ({
  trouverBaremeValide: vi.fn().mockResolvedValue(null),
}));

import { PATCH } from './route';

function dossierBase() {
  return {
    id: 'd-1', numeroDossier: 'DOS-2026-0001', statut: 'EN_ANALYSE',
    societeId: 's-1', societe: { id: 's-1', nom: 'SANLAM' },
    beneficiaire: 'Rakoto Jean',
    assureId: 'a-1', typeDossier: 'CONSULTATION', dateReception: new Date('2026-05-10'),
    dateSoins: null, dateTraitementTechnique: null, dateReceptionDecompte: null,
    montantReclame: new Prisma.Decimal(1_000_000),
    montantValide: null, montantPaye: null, montantEligible: null,
    montantExclu: null, typeExclusion: null, motifExclusion: null,
    excluParId: null, excluLe: null,
    montantISA: null, referenceISA: null, montantCompta: null, referenceCompta: null,
    dateRapprochement: null, rapprochementPar: null, ecartRapprochement: null,
    priorite: 'NORMALE', motifPriorite: null, prioriteParId: null, prioriteLe: null,
    ticketModerateur: null, prestataireId: null, historique: '[]',
    gestionnaireAccueilId: null, gestionnaireTechniqueId: null, gestionnaireComptaId: null,
    gestionnaireControleMedicalId: null,
    datePaiement: null, referencePaiement: null, moyenPaiement: null,
    observations: null, nSS: null, motifRejet: null,
    gestionnaireAccueil: null, gestionnaireTechnique: null, gestionnaireCompta: null,
  };
}

function requetePatch(body: unknown, role: string): NextRequest {
  const r = new Request('http://localhost/api/dossiers/d-1', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', 'x-user-role': role, 'x-user-id': 'u-1' },
    body: JSON.stringify(body),
  });
  Object.defineProperty(r, 'nextUrl', { value: new URL('http://localhost/api/dossiers/d-1') });
  return r as unknown as NextRequest;
}

const CONTEXTE = { params: Promise.resolve({ id: 'd-1' }) };

beforeEach(() => {
  vi.clearAllMocks();
  txMocks.dossierUpdate.mockResolvedValue({ id: 'd-1', statut: 'EN_ANALYSE' });
  dbMocks.transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) =>
    fn({
      $queryRaw: txMocks.queryRaw,
      bareme: { findFirst: txMocks.baremeFindFirst },
      dossier: { findMany: txMocks.dossierFindMany, update: txMocks.dossierUpdate },
      etapeTraitement: {
        findMany: txMocks.etapeFindMany,
        update: txMocks.etapeUpdate,
        create: txMocks.etapeCreate,
      },
    })
  );
  dbMocks.dossierFindUnique.mockResolvedValue(dossierBase());
});

// ─── §1.3 — EN_PAIEMENT : rapprochement ISA × Comptabilité CONFIRMÉ ──────────

describe('Circuit cible — garde RAPPROCHEMENT_REQUIS pour EN_PAIEMENT', () => {
  beforeEach(() => {
    dbMocks.dossierFindUnique.mockResolvedValue({ ...dossierBase(), statut: 'EN_COMPTABILITE' });
  });

  it('aucun rapprochement CONFIRMÉ → 422 RAPPROCHEMENT_REQUIS (un import ne suffit pas)', async () => {
    dbMocks.rapprochementFindFirst.mockResolvedValue(null);

    const res = await PATCH(requetePatch({ statut: 'EN_PAIEMENT' }, 'COMPTABILITE'), CONTEXTE);

    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.raison).toBe('RAPPROCHEMENT_REQUIS');
    expect(txMocks.dossierUpdate).not.toHaveBeenCalled();
  });

  it('rapprochement PARTIEL non confirmé manuellement → 422 RAPPROCHEMENT_INCOMPLET', async () => {
    dbMocks.rapprochementFindFirst.mockResolvedValue({
      correspondance: 'PARTIELLE',
      justificationConfirmation: null,
      ecart: null,
      anomalies: '["ECART_MONTANT"]',
    });

    const res = await PATCH(requetePatch({ statut: 'EN_PAIEMENT' }, 'COMPTABILITE'), CONTEXTE);

    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.raison).toBe('RAPPROCHEMENT_INCOMPLET');
    expect(body.anomalies).toContain('ECART_MONTANT');
    expect(txMocks.dossierUpdate).not.toHaveBeenCalled();
  });

  it('rapprochement CORRESPONDANCE confirmé → EN_PAIEMENT autorisé', async () => {
    dbMocks.rapprochementFindFirst.mockResolvedValue({
      correspondance: 'CORRESPONDANCE',
      justificationConfirmation: null,
      ecart: null,
      anomalies: '[]',
    });

    const res = await PATCH(requetePatch({ statut: 'EN_PAIEMENT' }, 'COMPTABILITE'), CONTEXTE);

    expect(res.status).toBe(200);
    expect(txMocks.dossierUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ statut: 'EN_PAIEMENT' }) }),
    );
  });

  it('rapprochement PARTIEL confirmé AVEC justification → EN_PAIEMENT autorisé (vérification humaine)', async () => {
    dbMocks.rapprochementFindFirst.mockResolvedValue({
      correspondance: 'PARTIELLE',
      justificationConfirmation: 'Écart vérifié avec la caisse — solde à régler en janvier 2027.',
      ecart: null,
      anomalies: '["ECART_MONTANT"]',
    });

    const res = await PATCH(requetePatch({ statut: 'EN_PAIEMENT' }, 'COMPTABILITE'), CONTEXTE);

    expect(res.status).toBe(200);
    expect(txMocks.dossierUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ statut: 'EN_PAIEMENT' }) }),
    );
  });

  // ─── Arbitrage direction 16/12/2026 (option B) — dérogation encadrée ────────

  it('dérogation sans rapprochement confirmé + justification ≥ 20 caractères → EN_PAIEMENT tracé « DÉROGATION SANS rapprochement confirmé »', async () => {
    dbMocks.rapprochementFindFirst.mockResolvedValue(null);

    const res = await PATCH(requetePatch({
      statut: 'EN_PAIEMENT',
      justificationDerogation: 'Imports ISA en retard — paiement urgent assumé, rattrapage planifié.',
    }, 'COMPTABILITE'), CONTEXTE);

    expect(res.status).toBe(200);
    const data = txMocks.dossierUpdate.mock.calls[0][0].data;
    expect(data.statut).toBe('EN_PAIEMENT');
    const historique = JSON.parse(data.historique);
    expect(historique.some((h: { commentaire: string }) =>
      h.commentaire.includes('DÉROGATION SANS rapprochement confirmé'))).toBe(true);
    expect(historique.some((h: { commentaire: string }) =>
      h.commentaire.includes('rattrapage planifié'))).toBe(true);
  });

  it('dérogation avec justification < 20 caractères → 422 DEROGATION_JUSTIFICATION_INSUFFISANTE', async () => {
    dbMocks.rapprochementFindFirst.mockResolvedValue(null);

    const res = await PATCH(requetePatch({
      statut: 'EN_PAIEMENT',
      justificationDerogation: 'trop court',
    }, 'COMPTABILITE'), CONTEXTE);

    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.raison).toBe('DEROGATION_JUSTIFICATION_INSUFFISANTE');
    expect(txMocks.dossierUpdate).not.toHaveBeenCalled();
  });

  it('sans rapprochement NI dérogation → 422 avec le message actionnable mentionnant la dérogation possible', async () => {
    dbMocks.rapprochementFindFirst.mockResolvedValue(null);

    const res = await PATCH(requetePatch({ statut: 'EN_PAIEMENT' }, 'COMPTABILITE'), CONTEXTE);

    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.raison).toBe('RAPPROCHEMENT_REQUIS');
    expect(body.erreur).toContain('Dérogation possible');
    expect(txMocks.dossierUpdate).not.toHaveBeenCalled();
  });

  it('rapprochement PARTIEL non justifié + dérogation → EN_PAIEMENT autorisé (dossier maintenu en liste d\u2019attente)', async () => {
    dbMocks.rapprochementFindFirst.mockResolvedValue({
      correspondance: 'PARTIELLE',
      justificationConfirmation: null,
      ecart: null,
      anomalies: '["ECART_MONTANT"]',
    });

    const res = await PATCH(requetePatch({
      statut: 'EN_PAIEMENT',
      justificationDerogation: 'Écart connu et couvert par la facture de régularisation du prestataire.',
    }, 'COMPTABILITE'), CONTEXTE);

    expect(res.status).toBe(200);
    const data = txMocks.dossierUpdate.mock.calls[0][0].data;
    const historique = JSON.parse(data.historique);
    expect(historique.some((h: { commentaire: string }) =>
      h.commentaire.includes('DÉROGATION SANS rapprochement confirmé'))).toBe(true);
  });

  it('la dérogation est journalisée dans l\u2019audit (mention explicite « SANS rapprochement confirmé » + justification complète)', async () => {
    dbMocks.rapprochementFindFirst.mockResolvedValue(null);

    await PATCH(requetePatch({
      statut: 'EN_PAIEMENT',
      justificationDerogation: 'Imports ISA en retard — paiement urgent assumé, rattrapage planifié.',
    }, 'COMPTABILITE'), CONTEXTE);

    const { logAuditOperation } = await import('@/lib/audit-log');
    const appelDerogation = (logAuditOperation as ReturnType<typeof vi.fn>).mock.calls
      .map((c) => c[0])
      .find((p: { objet?: string }) => (p.objet ?? '').includes('SANS rapprochement confirmé'));
    expect(appelDerogation).toBeTruthy();
    expect(appelDerogation.motif).toContain('rattrapage planifié');
    expect(appelDerogation.nouveau).toMatchObject({
      statut: 'EN_PAIEMENT',
      derogationSansRapprochement: true,
    });
  });

  it('voie normale (rapprochement confirmé) → AUCUNE entrée d\u2019audit de dérogation', async () => {
    dbMocks.rapprochementFindFirst.mockResolvedValue({
      correspondance: 'CORRESPONDANCE',
      justificationConfirmation: null,
      ecart: null,
      anomalies: '[]',
    });

    await PATCH(requetePatch({ statut: 'EN_PAIEMENT' }, 'COMPTABILITE'), CONTEXTE);

    const { logAuditOperation } = await import('@/lib/audit-log');
    const appelDerogation = (logAuditOperation as ReturnType<typeof vi.fn>).mock.calls
      .map((c) => c[0])
      .find((p: { objet?: string }) => (p.objet ?? '').includes('SANS rapprochement confirmé'));
    expect(appelDerogation).toBeUndefined();
  });
});

// ─── §1 — PAYE : preuve comptable obligatoire ────────────────────────────────

describe('Circuit cible — garde PREUVE_PAIEMENT_REQUISE pour PAYE', () => {
  beforeEach(() => {
    dbMocks.dossierFindUnique.mockResolvedValue({ ...dossierBase(), statut: 'EN_PAIEMENT' });
  });

  it('VALIDE → PAYE directement : transition interdite par la matrice (400)', async () => {
    dbMocks.dossierFindUnique.mockResolvedValue({ ...dossierBase(), statut: 'VALIDE' });

    const res = await PATCH(requetePatch({ statut: 'PAYE' }, 'COMPTABILITE'), CONTEXTE);

    expect(res.status).toBe(400);
    expect(txMocks.dossierUpdate).not.toHaveBeenCalled();
  });

  it('EN_PAIEMENT → PAYE sans aucune preuve → 422 PREUVE_PAIEMENT_REQUISE', async () => {
    const res = await PATCH(requetePatch({ statut: 'PAYE' }, 'COMPTABILITE'), CONTEXTE);

    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.raison).toBe('PREUVE_PAIEMENT_REQUISE');
    expect(txMocks.dossierUpdate).not.toHaveBeenCalled();
  });

  it('EN_PAIEMENT → PAYE avec preuve complète (montant + date + référence) → autorisé', async () => {
    const res = await PATCH(requetePatch({
      statut: 'PAYE', montantPaye: 480000, datePaiement: '2026-09-15', referencePaiement: 'CHQ-10247',
    }, 'COMPTABILITE'), CONTEXTE);

    expect(res.status).toBe(200);
    expect(txMocks.dossierUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ statut: 'PAYE' }) }),
    );
  });

  it('EN_PAIEMENT → PAYE sans référence de paiement → 422 (preuve incomplète)', async () => {
    const res = await PATCH(requetePatch({
      statut: 'PAYE', montantPaye: 480000, datePaiement: '2026-09-15',
    }, 'COMPTABILITE'), CONTEXTE);

    expect(res.status).toBe(422);
    expect(txMocks.dossierUpdate).not.toHaveBeenCalled();
  });

  it('la preuve de paiement est réservée à COMPTABILITE/ADMIN (SANTE → 403)', async () => {
    const res = await PATCH(requetePatch({ montantPaye: 480000 }, 'SANTE'), CONTEXTE);

    expect(res.status).toBe(403);
    expect(txMocks.dossierUpdate).not.toHaveBeenCalled();
  });
});

// ─── §3 — Priorité (URGENT ≠ type de dossier) ────────────────────────────────

describe('Circuit cible — priorité : rôles autorisés et traçabilité', () => {
  it('ACCUEIL marque le dossier urgent à la réception → priorité + trace (autor/heure)', async () => {
    // Workflow REÇU 2026-12 : l'ACCUEIL ne peut agir que sur un dossier RECU
    // (verrou post-transmission côté serveur) — le scénario est bien « à la réception ».
    dbMocks.dossierFindUnique.mockResolvedValue({ ...dossierBase(), statut: 'RECU' });
    const res = await PATCH(requetePatch({ priorite: 'URGENTE', motifPriorite: 'Assuré hospitalisé — intervention imminente' }, 'ACCUEIL'), CONTEXTE);

    expect(res.status).toBe(200);
    const data = txMocks.dossierUpdate.mock.calls[0][0].data;
    expect(data.priorite).toBe('URGENTE');
    expect(data.prioriteParId).toBe('u-1');
    expect(data.prioriteLe).toBeInstanceOf(Date);
    // L'entrée historique mentionne la priorité
    const historique = JSON.parse(data.historique);
    expect(historique.some((h: { commentaire: string }) => h.commentaire.includes('Priorité URGENTE'))).toBe(true);
  });

  it('COMPTABILITE ne peut pas changer la priorité (403)', async () => {
    const res = await PATCH(requetePatch({ priorite: 'URGENTE' }, 'COMPTABILITE'), CONTEXTE);

    expect(res.status).toBe(403);
    expect(txMocks.dossierUpdate).not.toHaveBeenCalled();
  });

  it('ACCUEIL ne peut PAS modifier les montants (statut + priorité uniquement)', async () => {
    const res = await PATCH(requetePatch({ montantValide: 50000 }, 'ACCUEIL'), CONTEXTE);

    expect(res.status).toBe(403);
    expect(txMocks.dossierUpdate).not.toHaveBeenCalled();
  });

  it('TECHNIQUE ne peut pas modifier montantValide (répartir sans valider — D.3)', async () => {
    const res = await PATCH(requetePatch({ montantValide: 50000 }, 'TECHNIQUE'), CONTEXTE);

    expect(res.status).toBe(403);
    expect(txMocks.dossierUpdate).not.toHaveBeenCalled();
  });
});

// ─── §4 — Exclusion médicale partielle / totale ──────────────────────────────

describe('Circuit cible — exclusion médicale (médecin conseil)', () => {
  it('exclusion PARTIELLE : montant restant éligible CALCULÉ serveur (1 000 000 − 200 000 = 800 000)', async () => {
    const res = await PATCH(requetePatch({ montantExclu: 200000, motifExclusion: 'Acte non couvert au contrat' }, 'SANTE'), CONTEXTE);

    expect(res.status).toBe(200);
    const data = txMocks.dossierUpdate.mock.calls[0][0].data;
    expect(data.montantExclu).toBe(200000);
    expect(String(data.montantEligible)).toBe('800000');
    expect(data.typeExclusion).toBe('PARTIELLE');
    expect(data.motifExclusion).toBe('Acte non couvert au contrat');
    expect(data.excluParId).toBe('u-1');
    expect(data.excluLe).toBeInstanceOf(Date);
    // Le montant INITIAL n'est JAMAIS écrasé (aucun montantReclame dans la MAJ)
    expect(data.montantReclame).toBeUndefined();
    // Le dossier reste EN_ANALYSE (exclusion partielle) — statut inchangé
    expect(data.statut).toBeUndefined();
    const historique = JSON.parse(data.historique);
    expect(historique.some((h: { commentaire: string }) => h.commentaire.includes('Exclusion PARTIELLE'))).toBe(true);
    expect(historique.some((h: { commentaire: string }) => h.commentaire.includes('800000'))).toBe(true);
  });

  it('exclusion TOTALE (montant exclu = montant demandé) → REJETE, restant éligible 0, motif obligatoire', async () => {
    const res = await PATCH(requetePatch({ montantExclu: 1_000_000, motifExclusion: 'Dossier frauduleux — preuve falsifiée' }, 'SANTE'), CONTEXTE);

    expect(res.status).toBe(200);
    const data = txMocks.dossierUpdate.mock.calls[0][0].data;
    expect(data.typeExclusion).toBe('TOTALE');
    expect(String(data.montantEligible)).toBe('0');
    expect(data.statut).toBe('REJETE');
    // Compatibilité portails : le motif de rejet porte le motif d'exclusion
    expect(data.motifRejet).toBe('Dossier frauduleux — preuve falsifiée');
    expect(data.montantReclame).toBeUndefined(); // montant initial intact
  });

  it('exclusion SANS motif → 400 (motif obligatoire, partielle comme totale)', async () => {
    const res = await PATCH(requetePatch({ montantExclu: 200000 }, 'SANTE'), CONTEXTE);

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.erreur).toContain('motif');
    expect(txMocks.dossierUpdate).not.toHaveBeenCalled();
  });

  it('montant exclu SUPÉRIEUR au montant demandé → 400 (jamais négatif)', async () => {
    const res = await PATCH(requetePatch({ montantExclu: 1_500_000, motifExclusion: 'Erreur' }, 'SANTE'), CONTEXTE);

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.erreur).toContain('ne peut pas dépasser');
    expect(txMocks.dossierUpdate).not.toHaveBeenCalled();
  });

  it('l\u2019exclusion est réservée au médecin conseil (COMPTABILITE → 403)', async () => {
    const res = await PATCH(requetePatch({ montantExclu: 200000, motifExclusion: 'x' }, 'COMPTABILITE'), CONTEXTE);

    expect(res.status).toBe(403);
    expect(txMocks.dossierUpdate).not.toHaveBeenCalled();
  });

  it('l\u2019exclusion ne s\u2019applique qu\u2019en analyse (EN_PAIEMENT → 403 : verrou transmetteur — le médecin n\u2019est plus responsable après validation)', async () => {
    dbMocks.dossierFindUnique.mockResolvedValue({ ...dossierBase(), statut: 'EN_PAIEMENT' });

    const res = await PATCH(requetePatch({ montantExclu: 200000, motifExclusion: 'x' }, 'SANTE'), CONTEXTE);

    expect(res.status).toBe(403);
    expect(txMocks.dossierUpdate).not.toHaveBeenCalled();
  });
});
