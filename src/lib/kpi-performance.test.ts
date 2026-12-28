/**
 * Tests unitaires du moteur KPI (formules, sans base de données).
 * Scénarios du cahier des charges couverts au niveau moteur :
 * collaborateur multi-dossiers, transfert, suspension/reprise, retour pour
 * correction, dépassement de délai cible, collaborateurs simultanés,
 * changement d'objectif, périmètre de sécurité.
 *
 * UNITÉS (bascule « jours ouvrés » 28/12/2026) :
 *   - toutes les durées exposées sont en JOURS OUVRES (week-ends et fériés du
 *     calendrier exclus — les cas ci-dessous sont posés en pleine semaine
 *     lundi, où jours ouvrés et jours écoulés coïncident, plus des cas de
 *     week-end/férié dédiés) ;
 *   - les objectifs existent en DEUX ères : minutes calendaires (historique,
 *     comparaison inchangée) et jours ouvrés (actuelle) ;
 *   - la consommation d'objectif (ratio temps réel / cible) unifie les deux
 *     ères : conforme ⟺ consommation ≤ 1.
 */

import { describe, it, expect } from 'vitest';
import {
  tempsActifMs, tempsActifEtapeOuvreMinutes, calculerPerformance, calculerAlertes,
  objectifPour, objectifPourDate, consommationObjectif, conformeSelonConsommation,
  resoudrePerimetreKpi, delaiGlobalDossierJoursOuvres,
  chargerCalendrier, type EtapeChargee,
} from './kpi-performance';
import { MoteurJoursOuvres, CALENDRIER_DEFAUT, type CalendrierOuvre } from './jours-ouvres';
import { OBJECTIFS_DEFAUT_JOURS_OUVRES, OBJECTIFS_DEFAUT_MINUTES, SEUILS_DEFAUT } from './kpi-etapes';

const MIN = 60_000;

// ─── Fabriques d'étapes synthétiques ─────────────────────────────────────────

function etape(
  survol: Partial<EtapeChargee> & {
    id: string; dossierId: string; service: string; userId?: string | null;
    gestionnaireId?: string | null;
    dateAffectation: Date; dateFin?: Date | null; dateDebut?: Date | null;
    suspensions?: { suspenduA: Date; reprisA: Date | null; motif: string }[];
  },
): EtapeChargee {
  return {
    id: survol.id,
    dossierId: survol.dossierId,
    service: survol.service,
    userId: survol.userId ?? null,
    gestionnaireId: survol.gestionnaireId ?? null,
    type: survol.type ?? 'TRAVAIL',
    source: 'CIRCUIT',
    statutAvant: null,
    statutApres: null,
    motifReaffectation: null,
    motifRetour: null,
    createdAt: survol.dateAffectation,
    dateAffectation: survol.dateAffectation,
    dateDebut: survol.dateDebut ?? null,
    dateFin: survol.dateFin ?? null,
    suspensions: (survol.suspensions ?? []) as EtapeChargee['suspensions'],
    dossier: {
      id: survol.dossierId,
      numeroDossier: `D-${survol.dossierId}`,
      typeDossier: 'CONSULTATION',
      societeId: 'soc-1',
      statut: 'VALIDE',
      dateReception: survol.dateAffectation,
    },
  } as EtapeChargee;
}

/** Objectifs en vigueur : deux ères coexistent (versions antérieures conservées). */
const OBJECTIFS = [
  { service: 'ACCUEIL', typeDossier: null, delaiMinutes: 30, delaiJoursOuvres: null },
  { service: 'TECHNIQUE', typeDossier: null, delaiMinutes: 240, delaiJoursOuvres: null },
  { service: 'CONTROLE_MEDICAL', typeDossier: null, delaiMinutes: null, delaiJoursOuvres: 2 },
  { service: 'COMPTABILITE', typeDossier: null, delaiMinutes: null, delaiJoursOuvres: 1 },
];

const T0 = new Date('2026-06-01T08:00:00Z'); // lundi 11:00 heure locale (+03)
const PERIODE = { debut: new Date('2026-06-01T00:00:00Z'), fin: new Date('2026-07-01T00:00:00Z') };

// ─── Temps actif (les deux mesures) ──────────────────────────────────────────

describe('tempsActifMs (ère historique — minutes calendaires) et temps actif OUVRÉ', () => {
  it('exclut la durée suspendue d\u2019un dossier suspendu puis repris', () => {
    // 100 minutes de traitement, dont 40 suspendues → 60 actives
    const t = tempsActifMs(
      { dateAffectation: T0, dateDebut: T0, dateFin: new Date(T0.getTime() + 100 * MIN) },
      [{ suspenduA: new Date(T0.getTime() + 30 * MIN), reprisA: new Date(T0.getTime() + 70 * MIN), motif: 'Attente pièce' }],
      new Date(T0.getTime() + 120 * MIN),
    );
    expect(t).toBe(60 * MIN);
    // Temps ouvré : 60 min calendaires actives en pleine journée ouvrée
    // = 20 min OUVREES (journée de 24 h = 480 min ouvrées, écoulement uniforme)
    const m = new MoteurJoursOuvres(CALENDRIER_DEFAUT);
    const ouvre = tempsActifEtapeOuvreMinutes(
      m,
      { dateAffectation: T0, dateDebut: T0, dateFin: new Date(T0.getTime() + 100 * MIN) },
      [{ suspenduA: new Date(T0.getTime() + 30 * MIN), reprisA: new Date(T0.getTime() + 70 * MIN), motif: 'Attente pièce' }],
      new Date(T0.getTime() + 120 * MIN),
    );
    expect(ouvre).toBeCloseTo(20, 0); // 60 min calendaires actives = 20 min ouvrées
  });

  it('borne le temps actif à la fin de mesure pour une étape ouverte', () => {
    const t = tempsActifMs(
      { dateAffectation: T0, dateDebut: T0, dateFin: null }, [],
      new Date(T0.getTime() + 45 * MIN),
    );
    expect(t).toBe(45 * MIN);
  });
});

// ─── Scénarios exigés ────────────────────────────────────────────────────────

describe('KPI collaborateur — plusieurs dossiers', () => {
  it('compte les dossiers traités sans double comptage et calcule médiane/moyennes', () => {
    const etapes = [
      // Col1 : 2 dossiers traités (60 et 120 min de traitement actif)
      etape({ id: 'e1', dossierId: 'd1', service: 'TECHNIQUE', userId: 'col1',
        dateAffectation: T0, dateDebut: T0, dateFin: new Date(T0.getTime() + 60 * MIN) }),
      etape({ id: 'e2', dossierId: 'd2', service: 'TECHNIQUE', userId: 'col1',
        dateAffectation: T0, dateDebut: T0, dateFin: new Date(T0.getTime() + 120 * MIN) }),
      // d1 aussi traité par l'accueil (un dossier = 1 fois PAR SERVICE)
      etape({ id: 'e3', dossierId: 'd1', service: 'ACCUEIL', userId: 'col1',
        dateAffectation: T0, dateDebut: T0, dateFin: new Date(T0.getTime() + 20 * MIN) }),
    ];
    const perf = calculerPerformance(etapes, PERIODE, OBJECTIFS, { inclureAnnuel: false });
    const col1 = perf.parCollaborateur.find((c) => c.userId === 'col1');
    expect(col1).toBeDefined();
    expect(col1!.traites).toBe(3);          // 2 technique + 1 accueil (étapes distinctes)
    expect(col1!.attribues).toBe(3);
    // Durées en JOURS OUVRES : moyenne calculée sur les minutes ouvrées brutes
    // puis convertie une seule fois — intra-journée ouvrée, jour ouvré et jour
    // calendaire coïncident : moyenne (60+120+20)/3 = 66,67 min calendaires
    // = 0,0463 j ouvrés → 0,05 (aucune journée non ouvrée traversée).
    expect(col1!.tempsMoyenTraitementJoursOuvres).toBe(0.05);
    expect(col1!.delaiMedianTraitementJoursOuvres).toBe(0.04); // médiane 60 min = 60/1440 j ouvrés
    // Global : distinct dossiers = d1 + d2 = 2 (anti double comptage global)
    expect(perf.totalTraites).toBe(2);
  });
});

describe('KPI — dossier transféré entre deux collaborateurs', () => {
  it('attribue chaque période de responsabilité à son titulaire', () => {
    // Col1 travaille 60 min puis réaffectation ; Col2 termine en 30 min
    const etapes = [
      etape({ id: 'e1', dossierId: 'd1', service: 'TECHNIQUE', userId: 'col1',
        dateAffectation: T0, dateDebut: T0, dateFin: new Date(T0.getTime() + 60 * MIN),
        motifReaffectation: 'Réaffectation' }),
      etape({ id: 'e2', dossierId: 'd1', service: 'TECHNIQUE', userId: 'col2',
        dateAffectation: new Date(T0.getTime() + 60 * MIN), dateDebut: new Date(T0.getTime() + 60 * MIN),
        dateFin: new Date(T0.getTime() + 90 * MIN) }),
    ];
    const perf = calculerPerformance(etapes, PERIODE, OBJECTIFS, { inclureAnnuel: false });
    const col1 = perf.parCollaborateur.find((c) => c.userId === 'col1');
    const col2 = perf.parCollaborateur.find((c) => c.userId === 'col2');
    expect(col1!.traites).toBe(1);
    expect(col1!.tempsMoyenTraitementJoursOuvres).toBe(0.04); // 60 min intra-journée ouvrée = 60/1440 j ouvrés
    expect(col2!.traites).toBe(1);
    expect(col2!.tempsMoyenTraitementJoursOuvres).toBe(0.02); // 30 min = 30/1440 j ouvrés
    // Global : 1 dossier traité ; délai moyen de responsabilité = moyenne des
    // périodes (60 min pour col1 + 30 min pour col2) = 45 min = 0,03 j ouvrés
    expect(perf.totalTraites).toBe(1);
    expect(perf.delaiMoyenResponsabiliteJoursOuvres).toBe(0.03);
  });
});

describe('KPI — retour pour correction et dépassement de cible', () => {
  it('calcule le taux de retour et repère les étapes en retard (ères mixtes)', () => {
    const etapes = [
      // Conforme : 100 min < 240 min (ère minutes, TECHNIQUE)
      etape({ id: 'e1', dossierId: 'd1', service: 'TECHNIQUE', userId: 'col1',
        dateAffectation: T0, dateDebut: T0, dateFin: new Date(T0.getTime() + 100 * MIN) }),
      // Dépasse : 300 min > 240 min
      etape({ id: 'e2', dossierId: 'd2', service: 'TECHNIQUE', userId: 'col1',
        dateAffectation: T0, dateDebut: T0, dateFin: new Date(T0.getTime() + 300 * MIN) }),
      // Événement de retour sur d1
      etape({ id: 'e3', dossierId: 'd1', service: 'TECHNIQUE', userId: 'col1', type: 'RETOUR_CORRECTION' as const,
        dateAffectation: T0, dateDebut: T0, dateFin: T0 }),
      // Étape encore ouverte et dépassée (d3, COMPTABILITE cible 1 j ouvré =
      // 480 min ouvrées ; 400 min ouvrées écoulées à mesure... ci-dessous fin
      // de mesure choisie) → en cours ET en retard
      etape({ id: 'e4', dossierId: 'd3', service: 'COMPTABILITE', userId: 'col1',
        dateAffectation: T0, dateDebut: T0, dateFin: null }),
    ];
    const perf = calculerPerformance(etapes, PERIODE, OBJECTIFS, { inclureAnnuel: false });
    const col1 = perf.parCollaborateur.find((c) => c.userId === 'col1');
    expect(col1!.traites).toBe(2);
    // Retours : 1 dossier avec retour / 2 traités = 50 %
    expect(col1!.tauxRetourCorrection).toBe(50);
    expect(col1!.enCours).toBe(1);
    // d3 ouvert sur la période (fin de mesure > T0 + 1 j ouvré = 480 min ouvrées)
    // → dépasse la cible COMPTABILITE de 1 jour ouvré
    expect(col1!.enRetard).toBe(1);
    // Taux de respect : 1 conforme / 2 fermées = 50 %
    expect(col1!.tauxRespectDelais).toBe(50);
  });
});

describe('KPI — collaborateurs simultanés', () => {
  it('ne compte qu\u2019une fois chaque dossier au global malgré le parallélisme', () => {
    const mk = (i: number, user: string) => etape({
      id: `e${i}`, dossierId: `d${i}`, service: 'ACCUEIL', userId: user,
      dateAffectation: T0, dateDebut: T0, dateFin: new Date(T0.getTime() + 15 * MIN),
    });
    const etapes = [1, 2, 3, 4].flatMap((i) => [mk(i, `col${i}`), mk(10 + i, `col${i}`)]);
    const perf = calculerPerformance(etapes, PERIODE, OBJECTIFS, { inclureAnnuel: false });
    expect(perf.parCollaborateur).toHaveLength(4);
    expect(perf.parCollaborateur.every((c) => c.traites === 2)).toBe(true);
    expect(perf.totalTraites).toBe(8); // 8 dossiers distincts
  });
});

describe('KPI — identité collaborateur : repli sur le gestionnaire du référentiel', () => {
  it('les étapes sans userId restent visibles via gestionnaireId (noms référentiel)', () => {
    const etapes = [
      // Étape historique posée par l'administration : gestionnaire seul, pas de compte
      etape({ id: 'e1', dossierId: 'd1', service: 'ACCUEIL', userId: null,
        gestionnaireId: 'gest-1',
        dateAffectation: T0, dateDebut: T0, dateFin: new Date(T0.getTime() + 20 * MIN) }),
      // Étape portée par un compte
      etape({ id: 'e2', dossierId: 'd2', service: 'TECHNIQUE', userId: 'col1',
        dateAffectation: T0, dateDebut: T0, dateFin: new Date(T0.getTime() + 30 * MIN) }),
    ];
    const perf = calculerPerformance(etapes, PERIODE, OBJECTIFS, {
      noms: new Map([['gest-1', 'Rasolofo Nirina'], ['col1', 'Jean Rakoto (TECHNIQUE)']]),
      inclureAnnuel: false,
    });
    const gest = perf.parCollaborateur.find((c) => c.userId === 'gest-1');
    expect(gest).toBeDefined();
    expect(gest!.nom).toBe('Rasolofo Nirina');
    expect(gest!.service).toBe('ACCUEIL');
    expect(gest!.traites).toBe(1);
    expect(gest!.attribues).toBe(1);
    const col = perf.parCollaborateur.find((c) => c.userId === 'col1');
    expect(col).toBeDefined();
    expect(col!.traites).toBe(1);
    // Deux identités distinctes : aucune fusion ni double comptage
    expect(perf.parCollaborateur).toHaveLength(2);
    // Les agrégats global / par service restent inchangés
    expect(perf.totalTraites).toBe(2);
    expect(perf.parService.find((s) => s.service === 'ACCUEIL')!.traites).toBe(1);
  });

  it('une étape avec userId ET gestionnaireId compte une seule fois (priorité au compte)', () => {
    const etapes = [
      etape({ id: 'e1', dossierId: 'd1', service: 'ACCUEIL', userId: 'col1',
        gestionnaireId: 'gest-1',
        dateAffectation: T0, dateDebut: T0, dateFin: new Date(T0.getTime() + 20 * MIN) }),
    ];
    const perf = calculerPerformance(etapes, PERIODE, OBJECTIFS, { inclureAnnuel: false });
    expect(perf.parCollaborateur).toHaveLength(1);
    expect(perf.parCollaborateur[0].userId).toBe('col1');
  });
});

// ─── Objectifs : deux ères, défauts en jours ouvrés ──────────────────────────

describe('objectifs et seuils (ères de mesure)', () => {
  it('résout l\u2019objectif spécifique par type puis général, sinon le défaut en jours ouvrés', () => {
    const objectifs = [
      ...OBJECTIFS,
      { service: 'TECHNIQUE', typeDossier: 'HOSPITALISATION', delaiMinutes: null, delaiJoursOuvres: 3 },
    ];
    const specifique = objectifPour(objectifs, 'TECHNIQUE', 'HOSPITALISATION');
    expect(specifique.era).toBe('JOURS_OUVRES');
    expect(specifique.delaiJoursOuvres).toBe(3);
    // Général TECHNIQUE = version ère historique (minutes)
    const general = objectifPour(objectifs, 'TECHNIQUE', 'CONSULTATION');
    expect(general.era).toBe('MINUTES');
    expect(general.delaiMinutes).toBe(240);
    // Défaut : jours ouvrés de référence (§4 : ACCUEIL 0,5, COMPTABILITE 2,
    // CONTROLE_MEDICAL 4, TECHNIQUE 4)
    const defaut = objectifPour([], 'CONTROLE_MEDICAL', 'X');
    expect(defaut.era).toBe('JOURS_OUVRES');
    expect(defaut.delaiJoursOuvres).toBe(OBJECTIFS_DEFAUT_JOURS_OUVRES.CONTROLE_MEDICAL);
    expect(OBJECTIFS_DEFAUT_JOURS_OUVRES).toEqual({ ACCUEIL: 0.5, TECHNIQUE: 4, CONTROLE_MEDICAL: 4, COMPTABILITE: 2 });
    expect(OBJECTIFS_DEFAUT_MINUTES.ACCUEIL).toBe(30); // constante historique conservée
  });

  it('consommation d\u2019objectif unifie les deux ères (conforme ⟺ ≤ 1)', () => {
    // Ère JOURS_OUVRES : 480 min ouvrées sur cible 1 j (480 min) → 1 → conforme
    expect(conformeSelonConsommation(consommationObjectif(
      { era: 'JOURS_OUVRES', delaiMinutes: null, delaiJoursOuvres: 1 }, CALENDRIER_DEFAUT,
      { ouvreMinutes: 480, calendaireMs: 480 * MIN },
    ))).toBe(true);
    // 720 min ouvrées sur cible 1 j → 1,5 → dépassé
    expect(conformeSelonConsommation(consommationObjectif(
      { era: 'JOURS_OUVRES', delaiMinutes: null, delaiJoursOuvres: 1 }, CALENDRIER_DEFAUT,
      { ouvreMinutes: 720, calendaireMs: 720 * MIN },
    ))).toBe(false);
    // Ère MINUTES (historique) : la comparaison utilise le temps CALENDRIER —
    // règle inchangée même si le temps ouvré diffère (week-end dans la fenêtre)
    const objetHistorique = { era: 'MINUTES' as const, delaiMinutes: 240, delaiJoursOuvres: null };
    // 300 min calendaires > 240 → dépassé (bien que 300 min ouvrées ≤ cible convertie)
    expect(conformeSelonConsommation(consommationObjectif(
      objetHistorique, CALENDRIER_DEFAUT, { ouvreMinutes: 100, calendaireMs: 300 * MIN },
    ))).toBe(false);
    // 100 min calendaires ≤ 240 → conforme
    expect(conformeSelonConsommation(consommationObjectif(
      objetHistorique, CALENDRIER_DEFAUT, { ouvreMinutes: 100, calendaireMs: 100 * MIN },
    ))).toBe(true);
  });

  it('expose les seuils par défaut', () => {
    expect(SEUILS_DEFAUT.PROCHE_CIBLE).toBe(80);
    expect(SEUILS_DEFAUT.ACCUMULATION).toBe(20);
  });
});

// ─── Versionnage par dates d'entrée en vigueur (évaluation par époque) ───────

describe('objectifs versionnés — date d\u2019entrée en vigueur', () => {
  const ancienne = {
    service: 'COMPTABILITE', typeDossier: null, delaiMinutes: null, delaiJoursOuvres: 1,
    valideDu: new Date(T0.getTime() - 30 * 24 * 60 * MIN), valideAu: new Date(T0.getTime() + 10 * 24 * 60 * MIN),
  };
  const nouvelle = {
    service: 'COMPTABILITE', typeDossier: null, delaiMinutes: null, delaiJoursOuvres: 2,
    valideDu: new Date(T0.getTime() + 10 * 24 * 60 * MIN), valideAu: null,
  };

  it('objectifPourDate résout la version en vigueur à la date de référence', () => {
    // Avant la bascule : ancienne version (1 j ouvré)
    const avant = objectifPourDate([ancienne, nouvelle], 'COMPTABILITE', null, T0);
    expect(avant.era).toBe('JOURS_OUVRES');
    expect(avant.delaiJoursOuvres).toBe(1);
    // Après : nouvelle version (2 j ouvrés)
    const apres = objectifPourDate([ancienne, nouvelle], 'COMPTABILITE', null, new Date(T0.getTime() + 15 * 24 * 60 * MIN));
    expect(apres.delaiJoursOuvres).toBe(2);
    // À l'instant exact de l'entrée en vigueur (valideDu ≤ date) : nouvelle
    expect(objectifPourDate([ancienne, nouvelle], 'COMPTABILITE', null, nouvelle.valideDu!).delaiJoursOuvres).toBe(2);
    // Version future non applicable avant sa date → repli sur les défauts §4
    const future = {
      service: 'ACCUEIL', typeDossier: null, delaiMinutes: null, delaiJoursOuvres: 5,
      valideDu: new Date(T0.getTime() + 60 * 24 * 60 * MIN), valideAu: null,
    };
    expect(objectifPourDate([future], 'ACCUEIL', null, T0).delaiJoursOuvres)
      .toBe(OBJECTIFS_DEFAUT_JOURS_OUVRES.ACCUEIL); // 0,5 jour (§4)
    expect(objectifPourDate([future], 'ACCUEIL', null, future.valideDu!).delaiJoursOuvres).toBe(5);
  });

  it('calculerPerformance évalue chaque étape avec l\u2019objectif de SON époque', () => {
    // Étape A fermée AVANT la bascule (48 h lundi→mercredi = 2 j ouvrés) :
    // cible de l'époque 1 j → hors délais. Étape B fermée APRÈS (48 h) :
    // cible nouvelle 2 j → dans les délais. Aucune conversion rétroactive.
    const etapes = [
      etape({ id: 'ea', dossierId: 'd-a', service: 'COMPTABILITE', userId: 'col1',
        dateAffectation: T0, dateDebut: T0, dateFin: new Date(T0.getTime() + 48 * 60 * MIN) }),
      etape({ id: 'eb', dossierId: 'd-b', service: 'COMPTABILITE', userId: 'col1',
        dateAffectation: new Date(T0.getTime() + 11 * 24 * 60 * MIN), dateDebut: new Date(T0.getTime() + 11 * 24 * 60 * MIN),
        dateFin: new Date(T0.getTime() + 11 * 24 * 60 * MIN + 48 * 60 * MIN) }),
    ];
    const perf = calculerPerformance(etapes, PERIODE, [ancienne, nouvelle], { inclureAnnuel: false });
    expect(perf.totalTraites).toBe(2);
    expect(perf.traitesHorsDelais).toBe(1);
    expect(perf.traitesDansLesDelais).toBe(1);
    const svc = perf.parService.find((s) => s.service === 'COMPTABILITE')!;
    expect(svc.traitesHorsDelais).toBe(1);
    expect(svc.traitesDansLesDelais).toBe(1);
  });

  it('cible demi-journée (ACCUEIL 0,5 j ouvré) : conforme à 0,5, dépassé à 1', () => {
    const cible = { service: 'ACCUEIL', typeDossier: null, delaiMinutes: null, delaiJoursOuvres: 0.5 };
    // 12 h réelles lundi 11:00 → mardi 11:00 (24 h) = 1 j ouvré… on veut des
    // fractions : 12 h réelles intra-journée lundi = 0,5 j ouvré → conforme
    const fermeMidi = etape({ id: 'e1', dossierId: 'd1', service: 'ACCUEIL', userId: 'c1',
      dateAffectation: T0, dateDebut: T0, dateFin: new Date(T0.getTime() + 12 * 60 * MIN) });
    // 24 h réelles (lundi 11:00 → mardi 11:00) = 1 j ouvré > 0,5 → dépassé
    const fermeUnJour = etape({ id: 'e2', dossierId: 'd2', service: 'ACCUEIL', userId: 'c1',
      dateAffectation: T0, dateDebut: T0, dateFin: new Date(T0.getTime() + 24 * 60 * MIN) });
    const perf = calculerPerformance([fermeMidi, fermeUnJour], PERIODE, [cible], { inclureAnnuel: false });
    expect(perf.traitesDansLesDelais).toBe(1);
    expect(perf.traitesHorsDelais).toBe(1);
    // Consommation directe : 240 min ouvrées / (0,5 j × 480) = 1 → conforme (marge)
    expect(conformeSelonConsommation(consommationObjectif(
      { era: 'JOURS_OUVRES', delaiMinutes: null, delaiJoursOuvres: 0.5 }, CALENDRIER_DEFAUT,
      { ouvreMinutes: 240, calendaireMs: 240 * MIN },
    ))).toBe(true);
    expect(conformeSelonConsommation(consommationObjectif(
      { era: 'JOURS_OUVRES', delaiMinutes: null, delaiJoursOuvres: 0.5 }, CALENDRIER_DEFAUT,
      { ouvreMinutes: 481, calendaireMs: 481 * MIN },
    ))).toBe(false);
  });
});

// ─── Durées en jours ouvrés : week-end, férié, fuseau ────────────────────────

describe('Durées en JOURS OUVRES (week-end, férié, calendrier configurable)', () => {
  it('dossier traversant un week-end : vendredi 16:00 → lundi 10:00 = 0,75 j ouvré', () => {
    const vendredi16h = new Date('2026-06-05T13:00:00Z'); // 16:00 locale
    const lundi10h = new Date('2026-06-08T07:00:00Z');    // 10:00 locale
    const perf = calculerPerformance([
      etape({ id: 'e1', dossierId: 'd1', service: 'TECHNIQUE', userId: 'col1',
        dateAffectation: vendredi16h, dateDebut: vendredi16h, dateFin: lundi10h }),
    ], PERIODE, OBJECTIFS, { inclureAnnuel: false });
    expect(perf.delaiMoyenTraitementJoursOuvres).toBe(0.75);
    const col = perf.parCollaborateur.find((c) => c.userId === 'col1');
    expect(col!.tempsMoyenTraitementJoursOuvres).toBe(0.75);
  });

  it('dossier traversant un jour férié : la journée fériée ne compte pas', () => {
    // Mardi 2026-06-02 férié : lundi 11:00 locale → mardi 11:00 locale
    // = 260 min ouvrées (lundi seulement) = 0,54 j ouvré (au lieu de 1)
    const calendrier: CalendrierOuvre = {
      joursTravailles: [1, 2, 3, 4, 5],
      joursFeries: new Set(['2026-06-02']),
      minutesParJourOuvre: 480,
    };
    const perf = calculerPerformance([
      etape({ id: 'e1', dossierId: 'd1', service: 'TECHNIQUE', userId: 'col1',
        dateAffectation: T0, dateDebut: T0, dateFin: new Date(T0.getTime() + 24 * 60 * MIN) }),
    ], PERIODE, OBJECTIFS, { inclureAnnuel: false, calendrier });
    expect(perf.delaiMoyenTraitementJoursOuvres).toBe(0.54);
  });

  it('cible de référence : 2 jours ouvrés pour CONTROLE_MEDICAL — 3 jours ouvrés dépassent', () => {
    // 72 h lundi → jeudi en semaine pleine = 3 j ouvrés (1440 min ouvrées)
    const perf = calculerPerformance([
      etape({ id: 'e1', dossierId: 'd1', service: 'CONTROLE_MEDICAL', userId: 'col1',
        dateAffectation: T0, dateDebut: T0, dateFin: new Date(T0.getTime() + 72 * 60 * MIN) }),
    ], PERIODE, OBJECTIFS, { inclureAnnuel: false });
    expect(perf.delaiMoyenTraitementJoursOuvres).toBe(3);
    // Étape FERMÉE hors délais : comptabilisée au taux de respect (pas enRetard,
    // réservé aux étapes encore ouvertes)
    expect(perf.tauxRespectDelais).toBe(0); // 3 j ouvrés > cible 2 j ouvrés → hors délais
    expect(perf.parService.find((s) => s.service === 'CONTROLE_MEDICAL')!.tauxRespectDelais).toBe(0);
  });

  it('dossier traité en 2 jours ouvrés exactement → conforme (cible 2 j ouvrés)', () => {
    const perf = calculerPerformance([
      etape({ id: 'e1', dossierId: 'd1', service: 'CONTROLE_MEDICAL', userId: 'col1',
        dateAffectation: T0, dateDebut: T0, dateFin: new Date(T0.getTime() + 48 * 60 * MIN) }),
    ], PERIODE, OBJECTIFS, { inclureAnnuel: false });
    expect(perf.delaiMoyenTraitementJoursOuvres).toBe(2);
    expect(perf.tauxRespectDelais).toBe(100); // 2 j ouvrés ≤ cible 2 j ouvrés
  });
});

// ─── Unité des délais : JOURS OUVRES (cas de référence en pleine semaine) ────

describe('Unité des délais : tous en JOURS OUVRES', () => {
  it('dossier traité en moins d\u2019une journée ouvrée → 0,5 j ouvré (12 h en pleine semaine)', () => {
    const perf = calculerPerformance([
      etape({ id: 'e1', dossierId: 'd1', service: 'TECHNIQUE', userId: 'col1',
        dateAffectation: T0, dateDebut: T0, dateFin: new Date(T0.getTime() + 12 * 60 * MIN) }),
    ], PERIODE, OBJECTIFS, { inclureAnnuel: false });
    expect(perf.delaiMoyenTraitementJoursOuvres).toBe(0.5);
    const col = perf.parCollaborateur.find((c) => c.userId === 'col1');
    expect(col!.tempsMoyenTraitementJoursOuvres).toBe(0.5);
    expect(perf.parService.find((s) => s.service === 'TECHNIQUE')!.tempsMoyenTraitementJoursOuvres).toBe(0.5);
  });

  it('dossier en cours : jours OUVRES écoulés depuis la prise en charge (36 h → 1,5 j ouvrés)', () => {
    const finMesure = new Date(T0.getTime() + 37 * 60 * MIN);
    // Prise en charge à T0+1h → 36 h écoulées en pleine semaine = 1,5 j ouvrés.
    // L'alerte d'un dossier ouvert porte le même champ en jours ouvrés.
    const alertes = calculerAlertes([
      etape({ id: 'e1', dossierId: 'd1', service: 'TECHNIQUE', userId: 'col1',
        dateAffectation: T0, dateDebut: T0, dateFin: null }),
    ], { debut: T0, fin: finMesure }, OBJECTIFS, [], CALENDRIER_DEFAUT);
    expect(alertes.dossiersDepasses[0]?.joursOuvresEcoules).toBeCloseTo(1.54, 2); // 37 h = 1,54 j ouvrés
  });

  it('valeurs nulles / dates manquantes : prise en charge sans dateDebut → null ; étape ouverte jamais comptée traitée', () => {
    const perf = calculerPerformance([
      // Fermée SANS dateDebut (« traitement instantané ») : pas de prise en charge mesurable
      etape({ id: 'e1', dossierId: 'd1', service: 'TECHNIQUE', userId: 'col1',
        dateAffectation: T0, dateDebut: null, dateFin: new Date(T0.getTime() + 8 * MIN) }),
      // Encore ouverte : ni traitée ni prise en charge — mais jours ouvrés écoulés mesurables
      etape({ id: 'e2', dossierId: 'd2', service: 'TECHNIQUE', userId: 'col1',
        dateAffectation: T0, dateDebut: T0, dateFin: null }),
    ], PERIODE, OBJECTIFS, { inclureAnnuel: false });
    const col = perf.parCollaborateur.find((c) => c.userId === 'col1');
    expect(col!.delaiMoyenPriseEnChargeJoursOuvres).toBeNull(); // aucune prise en charge mesurable
    expect(col!.traites).toBe(1); // la fermée seulement
    expect(col!.enCours).toBe(1);
    expect(perf.delaiMedianTraitementJoursOuvres).toBe(0.01); // 8 min = 8/1440 j ouvrés → 0,01
  });
});

// ─── Alertes ─────────────────────────────────────────────────────────────────

describe('alertes', () => {
  it('classe proche cible / dépassé et signale l\u2019accumulation (ères mixtes)', () => {
    const etapes = [
      // Ouverte à 85 % de la cible (255/300 min) → proche
      etape({ id: 'e1', dossierId: 'd1', service: 'TECHNIQUE', userId: 'col1',
        dateAffectation: T0, dateDebut: T0, dateFin: null }),
      // Ouverte à 200 % d'une cible ACCUEIL 30 min (60 min) → dépassé
      etape({ id: 'e2', dossierId: 'd2', service: 'ACCUEIL', userId: 'col1',
        dateAffectation: T0, dateDebut: T0, dateFin: null }),
    ];
    const finMesure = new Date(T0.getTime() + 210 * MIN);
    // e1 : 210 min / cible 240 = 87,5 % → proche ; e2 : 210/30 = 700 % → dépassé
    const alertes = calculerAlertes(etapes, { debut: T0, fin: finMesure }, OBJECTIFS, []);
    expect(alertes.dossiersProches.map((a) => a.numeroDossier)).toContain('D-d1');
    expect(alertes.dossiersDepasses.map((a) => a.numeroDossier)).toContain('D-d2');
  });

  it('dossier ouvert dépassant la cible en jours ouvrés : dépassement détecté sur temps OUVRÉ', () => {
    // COMPTABILITE cible 1 j ouvré (480 min ouvrées) : ouvert du vendredi 16:00
    // au lundi 19:00 locale (week-end non compté) = 160 (ven) + 380 (lun)
    // = 540 min ouvrées → 112,5 % → dépassé. En minutes HISTORIQUES calendaires,
    // 75 h auraient donné 1500 % : la consommation en jours ouvrés évite de
    // pénaliser les week-ends non travaillés.
    const vendredi16h = new Date('2026-06-05T13:00:00Z'); // 16:00 locale vendredi
    const finMesure = new Date('2026-06-08T16:00:00Z');   // 19:00 locale lundi
    const alertes = calculerAlertes([
      etape({ id: 'e1', dossierId: 'd1', service: 'COMPTABILITE', userId: 'col1',
        dateAffectation: vendredi16h, dateDebut: vendredi16h, dateFin: null }),
    ], { debut: vendredi16h, fin: finMesure }, OBJECTIFS, [], CALENDRIER_DEFAUT);
    expect(alertes.dossiersDepasses).toHaveLength(1);
    expect(alertes.dossiersDepasses[0].pourcentageObjectif).toBe(112.5); // 540/480
    expect(alertes.dossiersDepasses[0].joursOuvresEcoules).toBeCloseTo(1.13, 2);
  });
});

describe('délai global réception → clôture (en jours ouvrés)', () => {
  it('utilise la dernière étape fermée', () => {
    const jours = delaiGlobalDossierJoursOuvres(T0, [
      { dateFin: new Date(T0.getTime() + 60 * MIN), service: 'ACCUEIL' },
      { dateFin: new Date(T0.getTime() + 500 * MIN), service: 'COMPTABILITE' },
      { dateFin: null, service: 'TECHNIQUE' },
    ]);
    expect(jours).toBe(0.35); // 500 min intra-journée ouvrée = 500/1440 j ouvrés → 0,35
  });
});

// ─── Sécurité : périmètre résolu côté serveur ────────────────────────────────

describe('resoudrePerimetreKpi (anti-usurpation d\u2019identité)', () => {
  it('un collaborateur de service est borné au service de SON rôle (matrice 14/12/2026)', () => {
    // Module « kpi-collaborateurs » = MODIFICATION pour tous les rôles
    // internes : le collaborateur consulte la performance de SON service,
    // jamais celle des autres services (userId param inclus dans la borne).
    const r = resoudrePerimetreKpi('ACCUEIL', 'col1', 'col2');
    expect(r.niveau).toBe('SERVICE');
    expect(r.serviceEffective).toBe('ACCUEIL');
    expect(r.userIdEffective).toBe('col2');
  });
  it('chaque rôle de service est borné à SON service', () => {
    expect(resoudrePerimetreKpi('TECHNIQUE', 't1', null).serviceEffective).toBe('TECHNIQUE');
    expect(resoudrePerimetreKpi('COMPTABILITE', 'c1', null).serviceEffective).toBe('COMPTABILITE');
    expect(resoudrePerimetreKpi('SANTE', 's1', null).serviceEffective).toBe('CONTROLE_MEDICAL');
    // Aucune consultation croisée : l'identifiant d'un autre service reste
    // dans la borne du service du rôle.
    const r = resoudrePerimetreKpi('SANTE', 's1', 'c1');
    expect(r.niveau).toBe('SERVICE');
    expect(r.serviceEffective).toBe('CONTROLE_MEDICAL');
    expect(r.userIdEffective).toBe('c1');
  });
  it('l\u2019administrateur accède au périmètre global', () => {
    const r = resoudrePerimetreKpi('ADMINISTRATEUR', 'admin1', 'col2');
    expect(r.niveau).toBe('GLOBAL');
    expect(r.userIdEffective).toBe('col2');
  });
  it('sans identité, aucun accès fonctionnel (fail-closed)', () => {
    const r = resoudrePerimetreKpi('ACCUEIL', null, 'col2');
    expect(r.niveau).toBe('PERSONNEL');
    expect(r.userIdEffective).toBeNull();
    expect(r.serviceEffective).toBeNull();
  });
});

// ─── R1 / R2 : Direction Générale et Responsable de service ─────────────────

describe('resoudrePerimetreKpi (rôles R1 / R2)', () => {
  it('R1 — la Direction Générale consulte en GLOBAL (comme l\u2019admin, sans paramétrage)', () => {
    const r = resoudrePerimetreKpi('DIRECTION_GENERALE', 'dg1', 'col2');
    expect(r.niveau).toBe('GLOBAL');
    expect(r.userIdEffective).toBe('col2');
    expect(r.serviceEffective).toBeNull();
  });
  it('R1 — la Direction Générale sans paramètre voit tout sans borne utilisateur', () => {
    const r = resoudrePerimetreKpi('DIRECTION_GENERALE', 'dg1', null);
    expect(r.niveau).toBe('GLOBAL');
    expect(r.userIdEffective).toBeNull();
  });
  it('R2 — le responsable de service est borné à SON service (écrase tout paramètre)', () => {
    const r = resoudrePerimetreKpi('RESPONSABLE_SERVICE', 'resp1', 'col2', 'TECHNIQUE');
    expect(r.niveau).toBe('SERVICE');
    expect(r.serviceEffective).toBe('TECHNIQUE');
    // userId param accepté mais toujours INCLUS dans la borne service
    expect(r.userIdEffective).toBe('col2');
  });
  it('R2 — fail-closed : sans service associé, serviceEffective est null (la route refuse)', () => {
    const r = resoudrePerimetreKpi('RESPONSABLE_SERVICE', 'resp1', null, null);
    expect(r.niveau).toBe('SERVICE');
    expect(r.serviceEffective).toBeNull();
  });
  it('R2 — le service du compte prime sur un service demandé contradictoire', () => {
    // le 4e argument représente la valeur du compte ; la route n'appelle la
    // résolution QU'AVEC la valeur du compte — un paramètre client est ignoré.
    const r = resoudrePerimetreKpi('RESPONSABLE_SERVICE', 'resp1', null, 'COMPTABILITE');
    expect(r.serviceEffective).toBe('COMPTABILITE');
  });
  it('un rôle inconnu reste sans accès (fail-closed, comme avant)', () => {
    const r = resoudrePerimetreKpi('UTILISATEUR', 'x1', 'x2');
    expect(r.niveau).toBe('PERSONNEL');
    expect(r.userIdEffective).toBe('x1');
    expect(r.serviceEffective).toBeNull();
  });
});

// ─── Repli calendrier : configuration absente → défaut lun–ven ──────────────

describe('chargerCalendrier (repli sans base — table non migrée)', () => {
  it('retourne le calendrier par défaut en cas d\u2019erreur d\u2019accès', async () => {
    const cal = await chargerCalendrier();
    expect(cal.joursTravailles).toEqual([1, 2, 3, 4, 5]);
    expect(cal.minutesParJourOuvre).toBe(480);
  });
});
