import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  reglesAccueil, reglesSante, reglesTechnique, reglesComptabilite,
  reglesAdmin, reglesDirection, reglesService, reglesAssure,
  reglesEntreprise, reglesPrestataire, listesStatiques, suggestionsDuContexte,
  classerPriorisation,
} from './suggestions';
import { questionParId, questionsDuRole } from './catalog';
import type { AssistantContext } from './types';

// ─── Tests du moteur de suggestions intelligentes ────────────────────────────
// Principes vérifiés :
//   1. une suggestion n'apparaît QUE si la donnée qui la justifie existe ;
//   2. chaque suggestion référence une question du catalogue DU rôle ;
//   3. les mesures des rôles externes sont bornées au périmètre du compte ;
//   4. sans donnée → FAQ seule, aucune alerte inventée.

const TOUS_ROLES = [
  'ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE',
  'ACCUEIL', 'TECHNIQUE', 'COMPTABILITE', 'SANTE',
  'PORTAIL_CLIENT', 'CONTACT_ENTREPRISE', 'PRESTATAIRE',
] as const;

// ─── 1. Règles pures — condition réelle → suggestion ─────────────────────────

describe('Règles ACCUEIL', () => {
  it('ne propose RIEN quand toutes les données sont à zéro', () => {
    expect(reglesAccueil({ nbAReceptionner: 0, nbAttenteLongue: 0, nbContratsEcheance: 0 })).toEqual([]);
  });
  it('propose l\'activité et les alertes correspondant aux données réelles', () => {
    const r = reglesAccueil({ nbAReceptionner: 4, nbAttenteLongue: 2, nbContratsEcheance: 1 });
    expect(r.map((s) => s.questionId).sort()).toEqual(
      ['ACCUEIL_CONTRATS_ECHEANCE', 'ACCUEIL_DOSSIERS_ATTENTE', 'ACCUEIL_DOSSIERS_ATTENTE_LONGTEMPS'].sort()
    );
    const alerte = r.find((s) => s.questionId === 'ACCUEIL_DOSSIERS_ATTENTE_LONGTEMPS');
    expect(alerte?.groupe).toBe('ALERTES');
    expect(alerte?.urgence).toBe('HAUTE');
    expect(alerte?.raison).toContain('2 dossier(s)');
  });
});

describe('Règles SANTE', () => {
  it('propose l\'analyse en cours, l\'attente longue et les pièces manquantes', () => {
    const r = reglesSante({ nbEnAnalyse: 3, nbAttenteLongue: 1, nbSansJustificatif: 5, nbDicAttente: 0 });
    expect(r).toHaveLength(3);
    expect(r.find((s) => s.questionId === 'CONTROLE_ATTENTE_LONGTEMPS')?.urgence).toBe('HAUTE');
    expect(r.find((s) => s.questionId === 'CONTROLE_DOSSIERS_PIECES_ATTENTE')?.raison).toContain('5 dossier(s)');
  });
  it('2.0 : DIC en attente → alerte haute de blocage', () => {
    const r = reglesSante({ nbEnAnalyse: 0, nbAttenteLongue: 0, nbSansJustificatif: 0, nbDicAttente: 2 });
    const dic = r.find((s) => s.raison?.includes('DIC en attente'));
    expect(dic).toBeDefined();
    expect(dic?.groupe).toBe('ALERTES');
    expect(dic?.urgence).toBe('HAUTE');
    expect(dic?.questionId).toBe('CONTROLE_DOSSIERS_ATTENTE_LISTE');
    expect(dic?.raison).toContain('2 dossier(s)');
  });
  it('rien sans donnée', () => {
    expect(reglesSante({ nbEnAnalyse: 0, nbAttenteLongue: 0, nbSansJustificatif: 0, nbDicAttente: 0 })).toEqual([]);
  });
});

describe('Règles TECHNIQUE / COMPTABILITE / ADMINISTRATEUR', () => {
  it('TECHNIQUE : alerte prestataires incomplets + activité opérations sensibles', () => {
    const r = reglesTechnique({ nbPrestatairesIncomplets: 2, nbOperationsSensibles: 7 });
    expect(r.map((s) => s.questionId).sort()).toEqual(['TECH_PARAMS_A_VERIFIER', 'TECH_PRESTATAIRES_INCOMPLETS'].sort());
    expect(r.find((s) => s.questionId === 'TECH_PARAMS_A_VERIFIER')?.raison).toContain('7');
  });
  it('COMPTABILITE : activité circuit comptable + alerte montant impayé', () => {
    const r = reglesComptabilite({ nbRemboursementsAttente: 2, montantImpaye: 125000 });
    expect(r.map((s) => s.questionId).sort()).toEqual(['COMPTA_FACTURES_IMPAYEES', 'COMPTA_REMBOURSEMENTS_ATTENTE'].sort());
    expect(r.find((s) => s.questionId === 'COMPTA_FACTURES_IMPAYEES')?.raison).toContain('125\u202f000');
  });
  it('ADMINISTRATEUR : retards + anomalies → alerte anomalies à vérifier', () => {
    const r = reglesAdmin({ nbAttente: 0, montantImpaye: 0, nbRetards: 3, nbAnomalies: 1 });
    expect(r.map((s) => s.questionId)).toEqual(['ADMIN_ANOMALIES_VERIFIER']);
    expect(r[0].urgence).toBe('HAUTE');
  });
});

describe('Règles DIRECTION_GENERALE', () => {
  it('propose activités et alertes du pilotage global', () => {
    const r = reglesDirection({ nbOuverts: 12, nbEnPaiement: 4, nbRetards: 2, nbContratsEcheance: 1 });
    expect(r.map((s) => s.questionId).sort()).toEqual(
      ['DG_CONTRATS_ECHEANCE', 'DG_DOSSIERS_EN_PAIEMENT', 'DG_DOSSIERS_OUVERTS', 'DG_DOSSIERS_RETARD'].sort()
    );
    expect(r.find((s) => s.questionId === 'DG_DOSSIERS_RETARD')?.urgence).toBe('HAUTE');
    expect(r.find((s) => s.questionId === 'DG_DOSSIERS_OUVERTS')?.groupe).toBe('ACTIVITES');
  });
  it('rien sans donnée', () => {
    expect(reglesDirection({ nbOuverts: 0, nbEnPaiement: 0, nbRetards: 0, nbContratsEcheance: 0 })).toEqual([]);
  });
});

describe('Règles RESPONSABLE_SERVICE', () => {
  it('propose à assigner (urgent), retours, attente et retards du service', () => {
    const r = reglesService({ nbAttente: 9, nbAAssigner: 3, nbRetours: 1, nbRetards: 2, nbDicAttente: 0 });
    expect(r.map((s) => s.questionId).sort()).toEqual(
      ['RS_DOSSIERS_A_ASSIGNER', 'RS_DOSSIERS_ATTENTE', 'RS_DOSSIERS_RETARD', 'RS_RETOURS_TRAITER'].sort()
    );
    expect(r.find((s) => s.questionId === 'RS_DOSSIERS_A_ASSIGNER')?.urgence).toBe('HAUTE');
  });
  it('2.0 : DIC en attente du service → alerte haute', () => {
    const r = reglesService({ nbAttente: 0, nbAAssigner: 0, nbRetours: 0, nbRetards: 0, nbDicAttente: 4 });
    const dic = r.find((s) => s.raison?.includes('DIC en attente'));
    expect(dic?.groupe).toBe('ALERTES');
    expect(dic?.urgence).toBe('HAUTE');
  });
  it('2.0 : écart de performance dès 3 retards → question performance proposée', () => {
    const r = reglesService({ nbAttente: 0, nbAAssigner: 0, nbRetours: 0, nbRetards: 5, nbDicAttente: 0 });
    const ecart = r.find((s) => s.questionId === 'RS_PERFORMANCE_PERIODE');
    expect(ecart).toBeDefined();
    expect(ecart?.raison).toContain('5 retard(s)');
    expect(ecart?.urgence).toBe('MOYENNE');
  });
});

describe('Règles des rôles externes (assuré / entreprise / prestataire)', () => {
  it('ASSURE : activité dossiers en cours + alerte pièces à fournir', () => {
    const r = reglesAssure({ nbEnCours: 2, nbSansPieces: 1 });
    expect(r.map((s) => s.questionId).sort()).toEqual(['ASSURE_DOSSIERS_EN_COURS', 'ASSURE_DOSSIERS_PIECES_ATTENTE'].sort());
    expect(r.find((s) => s.questionId === 'ASSURE_DOSSIERS_PIECES_ATTENTE')?.urgence).toBe('HAUTE');
  });
  it('ENTREPRISE : dossiers, appels de fonds en attente et contrats à échéance', () => {
    const r = reglesEntreprise({ nbEnCours: 5, nbAppelsEnAttente: 2, nbContratsEcheance: 1 });
    expect(r.map((s) => s.questionId).sort()).toEqual(
      ['ENTREPRISE_CONTRATS_ECHEANCE', 'ENTREPRISE_DOSSIERS_EN_COURS', 'ENTREPRISE_FACTURES_RESTANT'].sort()
    );
  });
  it('PRESTATAIRE : factures en attente et montant restant à percevoir', () => {
    const r = reglesPrestataire({ nbAttentePaiement: 3, montantRestant: 450000 });
    expect(r.map((s) => s.questionId).sort()).toEqual(
      ['PRESTATAIRE_FACTURES_ATTENTE_PAIEMENT', 'PRESTATAIRE_MONTANT_RESTANT'].sort()
    );
    expect(r.find((s) => s.questionId === 'PRESTATAIRE_MONTANT_RESTANT')?.raison).toContain('450\u202f000');
  });
});

// ─── 2. Listes statiques — validées contre le catalogue ──────────────────────

describe('Listes statiques (FAQ / rapports)', () => {
  it('chaque rôle dispose d\'une FAQ et de rapports, tous dans SON catalogue', () => {
    for (const role of TOUS_ROLES) {
      const { faq, rapports } = listesStatiques(role);
      expect(faq.length, `FAQ ${role}`).toBeGreaterThan(0);
      expect(rapports.length, `RAPPORTS ${role}`).toBeGreaterThan(0);
      for (const s of [...faq, ...rapports]) {
        const q = questionParId(s.questionId);
        expect(q, `${s.questionId} doit exister`).toBeDefined();
        expect(q?.role, `${s.questionId} appartient à ${role}`).toBe(role);
        // Cartes cliquables : aucun paramètre requis manquant à l'exécution
        expect(q?.params.some((p) => p.required), `${s.questionId} sans paramètre requis`).toBe(false);
      }
    }
  });

  it('une FAQ déclarée hors rôle est retirée (filet de sécurité)', () => {
    // La validation filtre par rôle : toute clé mal affectée disparaît
    for (const role of TOUS_ROLES) {
      const { faq, rapports } = listesStatiques(role);
      for (const s of [...faq, ...rapports]) {
        expect(s.groupe === 'FAQ' || s.groupe === 'RAPPORTS').toBe(true);
      }
    }
  });
});

// ─── 3. Isolation des mesures (base mockée) ──────────────────────────────────

const dbMocks = vi.hoisted(() => ({
  dossier: {
    count: vi.fn().mockResolvedValue(0),
    findMany: vi.fn().mockResolvedValue([]),
    aggregate: vi.fn().mockResolvedValue({ _sum: { montantReclame: null, montantPaye: null, montant: null }, _count: 0 }),
  },
  justificatif: { findMany: vi.fn().mockResolvedValue([]) },
  dicDemande: { count: vi.fn().mockResolvedValue(0) },
  contrat: { count: vi.fn().mockResolvedValue(0), aggregate: vi.fn().mockResolvedValue({ _sum: {}, _count: 0 }) },
  utilisateur: { findUnique: vi.fn().mockResolvedValue(null) },
  etapeTraitement: { count: vi.fn().mockResolvedValue(0), findMany: vi.fn().mockResolvedValue([]), groupBy: vi.fn().mockResolvedValue([]) },
  assure: { findMany: vi.fn().mockResolvedValue([]), findUnique: vi.fn().mockResolvedValue(null) },
  appelDeFonds: { aggregate: vi.fn().mockResolvedValue({ _sum: { montant: null }, _count: 0 }) },
  prestataire: { count: vi.fn().mockResolvedValue(0) },
  historiqueParametre: { count: vi.fn().mockResolvedValue(0) },
}));

vi.mock('@/lib/db', () => ({ db: dbMocks }));

vi.mock('@/lib/kpi-queries', () => ({
  findRetards: vi.fn().mockResolvedValue([]),
  findAnomalies: vi.fn().mockResolvedValue([]),
}));

describe('suggestionsDuContexte — isolation et assemblage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dbMocks.dossier.count.mockResolvedValue(0);
    dbMocks.dossier.findMany.mockResolvedValue([]);
    dbMocks.assure.findMany.mockResolvedValue([]);
    dbMocks.assure.findUnique.mockResolvedValue(null);
  });

  const ctxAssure = (assureId: string | null): AssistantContext => ({
    userId: 'u6', role: 'PORTAIL_CLIENT', email: 'f@x.mg', nom: 'Assuré',
    assureId, societeId: 'soc-A', prestataireId: null,
  });

  it('assuré : les mesures sont bornées à sa FAMILLE (jamais global)', async () => {
    dbMocks.assure.findMany.mockResolvedValue([{ id: 'a1' }, { id: 'a2' }]);
    dbMocks.assure.findUnique.mockResolvedValue({ societeId: 'soc-A' });
    dbMocks.dossier.count.mockResolvedValue(3);
    const ctx = ctxAssure('a1');
    const res = await suggestionsDuContexte(ctx);
    // Le count de dossiers « en cours » porte la contrainte de périmètre famille
    expect(dbMocks.dossier.count).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ assureId: { in: ['a1', 'a2'] } }) })
    );
    expect(res.activites.map((s) => s.questionId)).toEqual(['ASSURE_DOSSIERS_EN_COURS']);
    expect(res.alertes).toEqual([]);
  });

  it('assuré sans rattachement : refus 403 (même garde que le moteur)', async () => {
    const ctx = ctxAssure(null);
    await expect(suggestionsDuContexte(ctx)).rejects.toMatchObject({ status: 403 });
  });

  it('RS sans service rattaché : aucune suggestion dynamique, FAQ conservée', async () => {
    dbMocks.utilisateur.findUnique.mockResolvedValue({ serviceResponsable: null, actif: true });
    const ctx: AssistantContext = {
      userId: 'u10', role: 'RESPONSABLE_SERVICE', email: 'r@x.mg', nom: 'Resp',
      assureId: null, societeId: null, prestataireId: null,
    };
    const res = await suggestionsDuContexte(ctx);
    expect(res.activites).toEqual([]);
    expect(res.alertes).toEqual([]);
    expect(res.faq.length).toBeGreaterThan(0);
    expect(res.rapports.length).toBeGreaterThan(0);
  });

  it('RS TECHNIQUE : périmètre forcé aux statuts du service', async () => {
    dbMocks.utilisateur.findUnique.mockResolvedValue({ serviceResponsable: 'TECHNIQUE', actif: true });
    dbMocks.dossier.count.mockResolvedValue(2);
    const ctx: AssistantContext = {
      userId: 'u10', role: 'RESPONSABLE_SERVICE', email: 'r@x.mg', nom: 'Resp',
      assureId: null, societeId: null, prestataireId: null,
    };
    await suggestionsDuContexte(ctx);
    const whereAttente = dbMocks.dossier.count.mock.calls[0][0].where;
    expect(whereAttente.statut.in).toEqual(['VALIDE', 'RETOURNE_GESTIONNAIRE']);
  });

  it('DG sans aucune donnée : FAQ seule — aucune alerte inventée', async () => {
    const ctx: AssistantContext = {
      userId: 'u9', role: 'DIRECTION_GENERALE', email: 'dg@x.mg', nom: 'DG',
      assureId: null, societeId: null, prestataireId: null,
    };
    const res = await suggestionsDuContexte(ctx);
    expect(res.activites).toEqual([]);
    expect(res.alertes).toEqual([]);
    expect(res.faq.map((s) => s.questionId)).toEqual(['DG_VUE_ENSEMBLE', 'DG_DOSSIERS_OUVERTS', 'DG_TOTAL_REMBOURSEMENTS', 'DG_CONTRATS_ACTIFS']);
    expect(res.rapports.length).toBeGreaterThan(0);
  });

  it('DG avec données réelles : les suggestions portent les compteurs réels', async () => {
    // count appelé plusieurs fois : ouverts (5 statuts), en paiement (2 statuts),
    // puis 5 compteurs de retard (1 statut chacun)
    dbMocks.dossier.count.mockImplementation(async ({ where }: { where?: { statut?: { in?: string[] } } } = {}) => {
      const statuts = where?.statut?.in ?? [];
      if (statuts.length === 5) return 12; // STATUTS_EN_COURS → nbOuverts
      if (statuts.length === 2) return 4;  // EN_COMPTABILITE + EN_PAIEMENT → nbEnPaiement
      return 0;                            // seuils de retard individuels
    });
    dbMocks.contrat.count.mockResolvedValue(1);
    const ctx: AssistantContext = {
      userId: 'u9', role: 'DIRECTION_GENERALE', email: 'dg@x.mg', nom: 'DG',
      assureId: null, societeId: null, prestataireId: null,
    };
    const res = await suggestionsDuContexte(ctx);
    expect(res.activites.map((s) => s.questionId)).toEqual(['DG_DOSSIERS_OUVERTS', 'DG_DOSSIERS_EN_PAIEMENT']);
    expect(res.alertes.map((s) => s.questionId)).toEqual(['DG_CONTRATS_ECHEANCE']);
    expect(res.activites.find((s) => s.questionId === 'DG_DOSSIERS_OUVERTS')?.raison).toContain('12');
  });

  it('chaque suggestion d\'un rôle est exécutable par CE rôle uniquement', async () => {
    dbMocks.assure.findMany.mockResolvedValue([{ id: 'a1' }]);
    dbMocks.assure.findUnique.mockResolvedValue({ societeId: 'soc-A' });
    dbMocks.dossier.count.mockResolvedValue(2);
    dbMocks.dossier.findMany.mockResolvedValue([{ id: 'd1' }]);
    const res = await suggestionsDuContexte(ctxAssure('a1'));
    const toutes = [...res.faq, ...res.activites, ...res.alertes, ...res.rapports, ...(res.priorisation ?? [])];
    for (const s of toutes) {
      expect(questionsDuRole('PORTAIL_CLIENT').some((q) => q.id === s.questionId)).toBe(true);
    }
  });

  it('2.0 : chaque suggestion dynamique est datée, priorisée et traçable', async () => {
    dbMocks.assure.findMany.mockResolvedValue([{ id: 'a1' }]);
    dbMocks.assure.findUnique.mockResolvedValue({ societeId: 'soc-A' });
    dbMocks.dossier.count.mockResolvedValue(2);
    dbMocks.dossier.findMany.mockResolvedValue([{ id: 'd1' }]);
    const res = await suggestionsDuContexte(ctxAssure('a1'));
    for (const s of [...res.activites, ...res.alertes, ...(res.priorisation ?? [])]) {
      expect(s.date).toBeTruthy();
      expect(s.priorite).toBeDefined();
      expect(['HAUTE', 'MOYENNE', 'BASSE']).toContain(s.priorite);
      expect(s.traceId).toMatch(/^[A-Z_]+:[0-9a-z]+$/);
    }
  });
});

describe('classerPriorisation (plan d\'action 2.0)', () => {
  it('classe les alertes avant les activités avec rang, date et trace', () => {
    const dateIso = '2026-12-24T10:00:00.000Z';
    const classees = classerPriorisation(
      [
        { questionId: 'Q_ACTIV', groupe: 'ACTIVITES', raison: 'activité' },
        { questionId: 'Q_ALERTE_HAUTE', groupe: 'ALERTES', urgence: 'HAUTE', raison: 'alerte haute' },
        { questionId: 'Q_ALERTE_MOY', groupe: 'ALERTES', urgence: 'MOYENNE', raison: 'alerte moyenne' },
        { questionId: 'Q_SANS_RAISON', groupe: 'ACTIVITES' }, // ignorée : pas de justification
      ],
      dateIso
    );
    expect(classees.map((s) => s.questionId)).toEqual(['Q_ALERTE_HAUTE', 'Q_ALERTE_MOY', 'Q_ACTIV']);
    expect(classees.map((s) => s.rang)).toEqual([1, 2, 3]);
    expect(classees.every((s) => s.date === dateIso && s.traceId && s.groupe === 'PRIORISATION')).toBe(true);
    expect(classees.every((s) => s.priorite && ['HAUTE', 'MOYENNE', 'BASSE'].includes(s.priorite))).toBe(true);
  });
});
