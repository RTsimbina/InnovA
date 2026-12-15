/**
 * AUDIT 2026-12 — Décisions Comptabilité et réorientation DCI (§6), verrou
 * transmetteur généralisé (§8), notifications paiement/exclusion (§10).
 * Machine à états : statuts.ts — les gardes sont côté serveur (PATCH
 * /api/dossiers/[id]) ; un appel API direct ne contourne pas l'interface.
 *
 *   §1  rejet par la comptabilité (motif ≥ 10 obligatoire — §6.3) ;
 *   §2  réorientation Comptabilité → DCI (destinataire nommé + motif — §6.2) ;
 *   §3  traitement de la réorientation par le destinataire DCI (§6.2) ;
 *   §4  verrou transmetteur généralisé : le transmetteur ne peut plus modifier
 *       le dossier après transmission ; les retours rétablissent les droits (§8) ;
 *   §5  notifications EN_PAIEMENT / PAYE (§10).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';
import { Prisma } from '@prisma/client';

// ─── Mocks (hoistés) ─────────────────────────────────────────────────────────

const txMocks = vi.hoisted(() => ({
  queryRaw: vi.fn().mockResolvedValue([]),
  dossierUpdate: vi.fn(),
  dossierFindMany: vi.fn().mockResolvedValue([]),
  notificationCreateMany: vi.fn().mockResolvedValue({ count: 0 }),
  utilisateurFindMany: vi.fn().mockResolvedValue([]),
}));

const dbMocks = vi.hoisted(() => ({
  dossierFindUnique: vi.fn(),
  transaction: vi.fn(),
  utilisateurFindUnique: vi.fn(),
  rapprochementFindFirst: vi.fn(),
}));

const plafondMocks = vi.hoisted(() => ({
  verifierPlafondAnnuel: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  db: {
    dossier: { findUnique: dbMocks.dossierFindUnique },
    utilisateur: { findUnique: dbMocks.utilisateurFindUnique },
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

// lib/notifications réelle : creerNotifications écrit via tx.notification (mocké)

import { PATCH } from './route';

// ─── Outils de test ──────────────────────────────────────────────────────────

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

function dossierBase(statut: string) {
  return {
    id: 'd-1', numeroDossier: 'DOS-2026-0001', statut,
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
    techniqueAssigneeId: null, retourDestinataireId: null, retourMotif: null, retourneLe: null,
    createurId: 'u-accueil', santeAssigneeId: null,
    // Relations incluses (noms pour l'historique des responsables)
    santeAssignee: null, techniqueAssignee: null, retourDestinataire: null,
  };
}

/** Transaction mockée : rejoue le callback avec le client tx mocké. */
function transactionResoudre(statutApres = 'EN_PAIEMENT') {
  dbMocks.transaction.mockImplementation(async (cb: (tx: unknown) => Promise<unknown>) => cb({
    dossier: {
      update: txMocks.dossierUpdate.mockResolvedValue({ id: 'd-1', statut: statutApres, numeroDossier: 'DOS-2026-0001' }),
      findMany: txMocks.dossierFindMany,
    },
    utilisateur: { findMany: txMocks.utilisateurFindMany },
    notification: { createMany: txMocks.notificationCreateMany },
    $queryRaw: txMocks.queryRaw,
  }));
}

function notificationsEmises() {
  return txMocks.notificationCreateMany.mock.calls.flatMap((c) => c[0].data as Array<{ type: string; titre: string }>);
}

beforeEach(() => {
  vi.clearAllMocks();
  txMocks.queryRaw.mockResolvedValue([]);
  txMocks.dossierFindMany.mockResolvedValue([]);
  txMocks.utilisateurFindMany.mockResolvedValue([]);
  plafondMocks.verifierPlafondAnnuel.mockResolvedValue({
    autorise: true, raison: 'OK', message: '', details: {}, alertes: [],
  });
  dbMocks.rapprochementFindFirst.mockResolvedValue(null);
});

// ─── §1 — Rejet par la comptabilité (audit §6.3) ────────────────────────────

describe('Comptabilité — rejet d’un dossier (§6.3)', () => {
  it('EN_COMPTABILITE → REJETE sans motif → 400 (commentaire obligatoire)', async () => {
    dbMocks.dossierFindUnique.mockResolvedValue(dossierBase('EN_COMPTABILITE'));
    const res = await PATCH(requetePatch({ statut: 'REJETE' }, 'COMPTABILITE'), CONTEXTE);
    expect(res.status).toBe(400);
    expect(txMocks.dossierUpdate).not.toHaveBeenCalled();
  });

  it('EN_COMPTABILITE → REJETE avec motif ≥ 10 → 200 + notification REJET (créateur + technique)', async () => {
    dbMocks.dossierFindUnique.mockResolvedValue(dossierBase('EN_COMPTABILITE'));
    transactionResoudre('REJETE');
    const res = await PATCH(
      requetePatch({ statut: 'REJETE', motifRejet: 'Pièces comptables incohérentes avec ISA' }, 'COMPTABILITE'),
      CONTEXTE,
    );
    expect(res.status).toBe(200);
    const data = txMocks.dossierUpdate.mock.calls[0][0].data;
    expect(data.statut).toBe('REJETE');
    expect(data.motifRejet).toBe('Pièces comptables incohérentes avec ISA');
    const types = notificationsEmises().map((n) => n.type);
    expect(types).toContain('REJET');
  });

  it('EN_PAIEMENT → REJETE (comptabilité) → 200 — la clôture reste possible avant règlement', async () => {
    dbMocks.dossierFindUnique.mockResolvedValue(dossierBase('EN_PAIEMENT'));
    transactionResoudre('REJETE');
    const res = await PATCH(
      requetePatch({ statut: 'REJETE', motifRejet: 'Dossier réfusé après contrôle comptable' }, 'COMPTABILITE'),
      CONTEXTE,
    );
    expect(res.status).toBe(200);
    expect(txMocks.dossierUpdate.mock.calls[0][0].data.statut).toBe('REJETE');
  });

  it('EN_COMPTABILITE → REJETE par le service TECHNIQUE → 403 (matrice des rôles)', async () => {
    dbMocks.dossierFindUnique.mockResolvedValue(dossierBase('EN_COMPTABILITE'));
    const res = await PATCH(
      requetePatch({ statut: 'REJETE', motifRejet: 'Tentative hors périmètre comptable' }, 'TECHNIQUE'),
      CONTEXTE,
    );
    expect(res.status).toBe(403);
    expect(txMocks.dossierUpdate).not.toHaveBeenCalled();
  });
});

// ─── §2 — Réorientation Comptabilité → DCI (audit §6.2) ─────────────────────

describe('Comptabilité — réorientation vers la DCI (§6.2)', () => {
  it('sans destinataire nommé → 400 (le destinataire DCI doit être nommé)', async () => {
    dbMocks.dossierFindUnique.mockResolvedValue(dossierBase('EN_COMPTABILITE'));
    const res = await PATCH(
      requetePatch({ statut: 'TRANSMIS_DCI_COMPTA', retourMotif: 'Dossier à traiter par la DCI selon les pièces' }, 'COMPTABILITE'),
      CONTEXTE,
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.erreur).toContain('destinataire DCI');
  });

  it('motif trop court → 400 (commentaire obligatoire ≥ 10)', async () => {
    dbMocks.dossierFindUnique.mockResolvedValue(dossierBase('EN_COMPTABILITE'));
    const res = await PATCH(
      requetePatch({ statut: 'TRANSMIS_DCI_COMPTA', retourDestinataireId: 'u-dci', retourMotif: 'court' }, 'COMPTABILITE'),
      CONTEXTE,
    );
    expect(res.status).toBe(400);
  });

  it('destinataire TECHNIQUE actif + motif → 200, retourDestinataire posé, assignation technique réinitialisée, notification TRANSMISSION au destinataire', async () => {
    dbMocks.dossierFindUnique.mockResolvedValue(dossierBase('EN_COMPTABILITE'));
    dbMocks.utilisateurFindUnique.mockResolvedValue({ id: 'u-dci', nom: 'Hery', role: 'TECHNIQUE', actif: true });
    transactionResoudre('TRANSMIS_DCI_COMPTA');
    const res = await PATCH(
      requetePatch({ statut: 'TRANSMIS_DCI_COMPTA', retourDestinataireId: 'u-dci', retourMotif: 'Informations complémentaires attendues du gestionnaire' }, 'COMPTABILITE'),
      CONTEXTE,
    );
    expect(res.status).toBe(200);
    const data = txMocks.dossierUpdate.mock.calls[0][0].data;
    expect(data.statut).toBe('TRANSMIS_DCI_COMPTA');
    expect(data.retourDestinataireId).toBe('u-dci');
    expect(data.techniqueAssigneeId).toBeNull();
    const notifs = notificationsEmises();
    expect(notifs.some((n) => n.type === 'TRANSMISSION' && n.titre.includes('DCI'))).toBe(true);
  });

  it('destinataire SANTE inactif → 400 (compte actif du service CONTRÔLE MÉDICAL ou TECHNIQUE)', async () => {
    dbMocks.dossierFindUnique.mockResolvedValue(dossierBase('EN_COMPTABILITE'));
    dbMocks.utilisateurFindUnique.mockResolvedValue({ id: 'u-dm', nom: 'Méd', role: 'SANTE', actif: false });
    const res = await PATCH(
      requetePatch({ statut: 'TRANSMIS_DCI_COMPTA', retourDestinataireId: 'u-dm', retourMotif: 'Avis du directeur médical attendu sur ce dossier' }, 'COMPTABILITE'),
      CONTEXTE,
    );
    expect(res.status).toBe(400);
  });

  it('tentative par un rôle non comptable (ACCUEIL) → 403 (garde dispatch + réorientation réservée)', async () => {
    dbMocks.dossierFindUnique.mockResolvedValue(dossierBase('EN_COMPTABILITE'));
    const res = await PATCH(
      requetePatch({ statut: 'TRANSMIS_DCI_COMPTA', retourDestinataireId: 'u-dci', retourMotif: 'Tentative hors périmètre de l’accueil' }, 'ACCUEIL'),
      CONTEXTE,
    );
    expect(res.status).toBe(403);
  });

  it('§8 — verrou transmetteur : la comptabilité ne peut PLUS modifier après la réorientation', async () => {
    dbMocks.dossierFindUnique.mockResolvedValue(dossierBase('TRANSMIS_DCI_COMPTA'));
    const res = await PATCH(
      requetePatch({ observations: 'Tentative de modification après transmission' }, 'COMPTABILITE'),
      CONTEXTE,
    );
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.erreur).toContain('verrou transmetteur');
    expect(txMocks.dossierUpdate).not.toHaveBeenCalled();
  });
});

// ─── §3 — Traitement de la réorientation par le destinataire DCI ────────────

describe('DCI — traitement du dossier réorienté (§6.2)', () => {
  it('directeur médical (SANTE) : TRANSMIS_DCI_COMPTA → EN_ANALYSE (reprise de l’analyse) → 200', async () => {
    dbMocks.dossierFindUnique.mockResolvedValue(dossierBase('TRANSMIS_DCI_COMPTA'));
    transactionResoudre('EN_ANALYSE');
    const res = await PATCH(requetePatch({ statut: 'EN_ANALYSE' }, 'SANTE'), CONTEXTE);
    expect(res.status).toBe(200);
    expect(txMocks.dossierUpdate.mock.calls[0][0].data.statut).toBe('EN_ANALYSE');
  });

  it('gestionnaire de portefeuille (TECHNIQUE) : TRANSMIS_DCI_COMPTA → VALIDE → 200', async () => {
    dbMocks.dossierFindUnique.mockResolvedValue(dossierBase('TRANSMIS_DCI_COMPTA'));
    transactionResoudre('VALIDE');
    const res = await PATCH(requetePatch({ statut: 'VALIDE' }, 'TECHNIQUE'), CONTEXTE);
    expect(res.status).toBe(200);
    expect(txMocks.dossierUpdate.mock.calls[0][0].data.statut).toBe('VALIDE');
  });

  it('la comptabilité ne peut pas décider à la place de la DCI → 403 (matrice)', async () => {
    dbMocks.dossierFindUnique.mockResolvedValue(dossierBase('TRANSMIS_DCI_COMPTA'));
    const res = await PATCH(requetePatch({ statut: 'VALIDE' }, 'COMPTABILITE'), CONTEXTE);
    expect(res.status).toBe(403);
  });
});

// ─── §4 — Verrou transmetteur généralisé (audit §8) ─────────────────────────

describe('Verrou transmetteur — seul le responsable de l’étape modifie (§8)', () => {
  it('TECHNIQUE sur un dossier EN_COMPTABILITE (qu’il a transmis) → 403, même pour un simple champ', async () => {
    dbMocks.dossierFindUnique.mockResolvedValue(dossierBase('EN_COMPTABILITE'));
    const res = await PATCH(requetePatch({ observations: 'à modifié après transmission' }, 'TECHNIQUE'), CONTEXTE);
    expect(res.status).toBe(403);
    expect(txMocks.dossierUpdate).not.toHaveBeenCalled();
  });

  it('SANTE sur un dossier VALIDE (qu’il a validé) → 403 pour un champ métier', async () => {
    dbMocks.dossierFindUnique.mockResolvedValue(dossierBase('VALIDE'));
    const res = await PATCH(requetePatch({ observations: 'modif post-validation' }, 'SANTE'), CONTEXTE);
    expect(res.status).toBe(403);
    expect(txMocks.dossierUpdate).not.toHaveBeenCalled();
  });

  it('COMPTABILITE sur un dossier EN_ANALYSE (hors étape comptable) → 403', async () => {
    dbMocks.dossierFindUnique.mockResolvedValue(dossierBase('EN_ANALYSE'));
    const res = await PATCH(requetePatch({ observations: 'hors périmètre' }, 'COMPTABILITE'), CONTEXTE);
    expect(res.status).toBe(403);
    expect(txMocks.dossierUpdate).not.toHaveBeenCalled();
  });

  it('retour au directeur médical : les droits de SANTE sont rétablis (RETOURNE_DIRECTEUR_MEDICAL) → 200', async () => {
    dbMocks.dossierFindUnique.mockResolvedValue(dossierBase('RETOURNE_DIRECTEUR_MEDICAL'));
    transactionResoudre('RETOURNE_DIRECTEUR_MEDICAL');
    const res = await PATCH(requetePatch({ observations: 'Avis complémentaire consigné' }, 'SANTE'), CONTEXTE);
    expect(res.status).toBe(200);
    expect(txMocks.dossierUpdate).toHaveBeenCalled();
  });

  it('ACCUEIL sur un dossier transmis (EN_ANALYSE) → 403 (workflow REÇU, Étape 1)', async () => {
    dbMocks.dossierFindUnique.mockResolvedValue(dossierBase('EN_ANALYSE'));
    const res = await PATCH(requetePatch({ observations: 'retour en arrière' }, 'ACCUEIL'), CONTEXTE);
    expect(res.status).toBe(403);
  });

  it('l’ADMINISTRATEUR reste en supervision à toutes les étapes → 200', async () => {
    dbMocks.dossierFindUnique.mockResolvedValue(dossierBase('PAYE'));
    transactionResoudre('PAYE');
    const res = await PATCH(requetePatch({ observations: 'Note de supervision' }, 'ADMINISTRATEUR'), CONTEXTE);
    expect(res.status).toBe(200);
  });
});

// ─── §5 — Notifications paiement (audit §10) ────────────────────────────────

describe('Notifications — entrée en paiement et confirmation (§10)', () => {
  it('EN_COMPTABILITE → EN_PAIEMENT (rapprochement confirmé) → notification PAIEMENT_EN_COURS', async () => {
    dbMocks.dossierFindUnique.mockResolvedValue(dossierBase('EN_COMPTABILITE'));
    dbMocks.rapprochementFindFirst.mockResolvedValue({
      correspondance: 'CORRESPONDANCE', ecart: 0, anomalies: '[]', justificationConfirmation: null,
    });
    transactionResoudre('EN_PAIEMENT');
    const res = await PATCH(requetePatch({ statut: 'EN_PAIEMENT' }, 'COMPTABILITE'), CONTEXTE);
    expect(res.status).toBe(200);
    const types = notificationsEmises().map((n) => n.type);
    expect(types).toContain('PAIEMENT_EN_COURS');
  });

  it('EN_PAIEMENT sans rapprochement confirmé → 422 RAPPROCHEMENT_REQUIS (garde conservée)', async () => {
    dbMocks.dossierFindUnique.mockResolvedValue(dossierBase('EN_COMPTABILITE'));
    dbMocks.rapprochementFindFirst.mockResolvedValue(null);
    const res = await PATCH(requetePatch({ statut: 'EN_PAIEMENT' }, 'COMPTABILITE'), CONTEXTE);
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.raison).toBe('RAPPROCHEMENT_REQUIS');
    expect(txMocks.dossierUpdate).not.toHaveBeenCalled();
  });

  it('EN_PAIEMENT → PAYE avec preuve complète → notification PAIEMENT_CONFIRME au créateur + technique', async () => {
    dbMocks.dossierFindUnique.mockResolvedValue(dossierBase('EN_PAIEMENT'));
    transactionResoudre('PAYE');
    const res = await PATCH(
      requetePatch({ statut: 'PAYE', montantPaye: 500000, datePaiement: '2026-12-15', referencePaiement: 'VIR-2026-1201' }, 'COMPTABILITE'),
      CONTEXTE,
    );
    expect(res.status).toBe(200);
    expect(txMocks.dossierUpdate.mock.calls[0][0].data.statut).toBe('PAYE');
    const notifs = notificationsEmises();
    expect(notifs.some((n) => n.type === 'PAIEMENT_CONFIRME')).toBe(true);
  });
});
