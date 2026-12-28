/**
 * Tests unitaires de la fiche de performance individuelle (kpi-detail.ts —
 * calcul pur, sans base). Couvrent les vérifications exigées :
 * bouton « Voir » → bonnes données, dossiers réellement affectés, transferts
 * répartis entre collaborateurs, délais en JOURS, filtres, cohérence des
 * indicateurs avec les lignes détaillées, pagination, données manquantes.
 */

import { describe, it, expect } from 'vitest';
import { calculerDetailCollaborateur, type EtapeDetail } from './kpi-detail';
import type { ObjectifLigne, PeriodeKpi } from './kpi-performance';

const MIN = 60_000;
const T0 = new Date('2026-06-01T08:00:00Z');
const PERIODE: PeriodeKpi = {
  debut: new Date('2026-06-01T00:00:00Z'),
  fin: new Date('2026-07-01T00:00:00Z'),
};
const OBJECTIFS: ObjectifLigne[] = [
  { service: 'TECHNIQUE', typeDossier: null, delaiMinutes: 240, delaiJoursOuvres: null },
  { service: 'ACCUEIL', typeDossier: null, delaiMinutes: 30, delaiJoursOuvres: null },
  { service: 'COMPTABILITE', typeDossier: null, delaiMinutes: null, delaiJoursOuvres: 1 },
];
const FIN_MESURE = new Date('2026-07-01T00:00:00Z');

function etape(survol: Partial<EtapeDetail> & {
  id: string; dossierId: string; service: string; userId?: string | null;
  dateAffectation: Date; dateFin?: Date | null; dateDebut?: Date | null;
  type?: string; statutAvant?: string | null; statutApres?: string | null;
  motifReaffectation?: string | null; motifRetour?: string | null;
  numeroDossier?: string; statut?: string; beneficiaire?: string | null; assureNom?: string | null;
}): EtapeDetail {
  return {
    id: survol.id,
    dossierId: survol.dossierId,
    service: survol.service,
    userId: survol.userId ?? null,
    gestionnaireId: survol.gestionnaireId ?? null,
    type: survol.type ?? 'TRAVAIL',
    source: 'CIRCUIT',
    statutAvant: survol.statutAvant ?? null,
    statutApres: survol.statutApres ?? null,
    motifReaffectation: survol.motifReaffectation ?? null,
    motifRetour: survol.motifRetour ?? null,
    createdAt: survol.dateAffectation,
    dateAffectation: survol.dateAffectation,
    dateDebut: survol.dateDebut ?? null,
    dateFin: survol.dateFin ?? null,
    suspensions: [],
    dossier: {
      id: survol.dossierId,
      numeroDossier: survol.numeroDossier ?? `D-${survol.dossierId}`,
      typeDossier: 'CONSULTATION',
      societeId: 'soc-1',
      statut: survol.statut ?? 'VALIDE',
      dateReception: survol.dateAffectation,
      beneficiaire: survol.beneficiaire ?? 'Rakoto Jean',
      assureNom: survol.assureNom ?? null,
    },
  } as EtapeDetail;
}

const OPTIONS = (extra: Record<string, unknown> = {}) => ({
  nom: 'Test Collaborateur', finMesure: FIN_MESURE,
  filtres: { page: 1, pageEnCours: 1, parPage: 20 },
  ...extra,
});

describe('Fiche individuelle — transfert entre deux collaborateurs', () => {
  it('attribue à chacun UNIQUEMENT sa période de responsabilité', () => {
    const e1 = etape({ id: 'e1', dossierId: 'd1', service: 'TECHNIQUE', userId: 'col1',
      dateAffectation: T0, dateDebut: T0, dateFin: new Date(T0.getTime() + 60 * MIN),
      motifReaffectation: 'Congés' });
    const e2 = etape({ id: 'e2', dossierId: 'd1', service: 'TECHNIQUE', userId: 'col2',
      dateAffectation: new Date(T0.getTime() + 60 * MIN), dateDebut: new Date(T0.getTime() + 60 * MIN),
      dateFin: new Date(T0.getTime() + 90 * MIN) });
    const fiche1 = calculerDetailCollaborateur([e1], PERIODE, OBJECTIFS, OPTIONS());
    const fiche2 = calculerDetailCollaborateur([e2], PERIODE, OBJECTIFS, OPTIONS());
    // Col1 : sa ligne (60 min intra-journée ouvrée = 60/1440 = 0,04 j ouvré), pas celle de col2
    expect(fiche1.traites.total).toBe(1);
    expect(fiche1.traites.lignes[0].delaiJoursOuvres).toBe(0.04);
    expect(fiche1.traites.lignes[0].dateAffectation).toBe(T0.toISOString());
    // Col2 : sa ligne (30 min = 0,02 j ouvrés)
    expect(fiche2.traites.total).toBe(1);
    expect(fiche2.traites.lignes[0].delaiJoursOuvres).toBe(0.02);
    // Historique de chaque fiche : uniquement ses propres interventions
    expect(fiche1.interventionsParDossier['d1']).toHaveLength(1);
    expect(fiche1.interventionsParDossier['d1'][0].motif).toBe('Congés');
    expect(fiche2.interventionsParDossier['d1']).toHaveLength(1);
    expect(fiche2.interventionsParDossier['d1'][0].motif).toBeNull();
  });
});

describe('Fiche individuelle — délais en JOURS OUVRES', () => {
  it('délai réel en jours ouvrés et cible ère HISTORIQUE affichée en minutes (sans conversion)', () => {
    const e = etape({ id: 'e1', dossierId: 'd1', service: 'TECHNIQUE', userId: 'col1',
      dateAffectation: T0, dateDebut: T0, dateFin: new Date(T0.getTime() + 12 * 60 * MIN) });
    const fiche = calculerDetailCollaborateur([e], PERIODE, OBJECTIFS, OPTIONS());
    const l = fiche.traites.lignes[0];
    expect(l.delaiJoursOuvres).toBe(0.5);   // 12 h en pleine semaine = 240 min ouvrées = 0,5 j ouvré
    // Objectif ère historique (240 min calendaires) : la cible reste en minutes,
    // AUCUNE conversion aveugle en jours ouvrés (limite signalée à l'affichage)
    expect(l.delaiCibleJoursOuvres).toBeNull();
    expect(l.delaiCibleHistoriqueMinutes).toBe(240);
    expect(l.respect).toBe(false);          // 720 min calendaires > 240 min (règle historique)
  });

  it('cible ère ACTUELLE en jours ouvrés (COMPTABILITE 1 j ouvré)', () => {
    const e = etape({ id: 'e1', dossierId: 'd1', service: 'COMPTABILITE', userId: 'col1',
      dateAffectation: T0, dateDebut: T0, dateFin: new Date(T0.getTime() + 48 * 60 * MIN) });
    const fiche = calculerDetailCollaborateur([e], PERIODE, OBJECTIFS, OPTIONS());
    const l = fiche.traites.lignes[0];
    expect(l.delaiJoursOuvres).toBe(2);     // 48 h pleine semaine = 2 j ouvrés
    expect(l.delaiCibleJoursOuvres).toBe(1);
    expect(l.delaiCibleHistoriqueMinutes).toBeNull();
    expect(l.respect).toBe(false);          // 2 j ouvrés > cible 1 j ouvré
  });

  it('règle de respect identique au moteur : consommation ≤ 1', () => {
    const conforme = etape({ id: 'e1', dossierId: 'd1', service: 'TECHNIQUE', userId: 'col1',
      dateAffectation: T0, dateDebut: T0, dateFin: new Date(T0.getTime() + 120 * MIN) }); // 120 ≤ 240
    const depasse = etape({ id: 'e2', dossierId: 'd2', service: 'TECHNIQUE', userId: 'col1',
      dateAffectation: T0, dateDebut: T0, dateFin: new Date(T0.getTime() + 300 * MIN) }); // 300 > 240
    const fiche = calculerDetailCollaborateur([conforme, depasse], PERIODE, OBJECTIFS, OPTIONS());
    expect(fiche.traites.lignes.find((l) => l.dossierId === 'd1')!.respect).toBe(true);
    expect(fiche.traites.lignes.find((l) => l.dossierId === 'd2')!.respect).toBe(false);
    // Indicateurs détaillés cohérents avec les lignes
    expect(fiche.indicateurs.nbDansLesDelais).toBe(1);
    expect(fiche.indicateurs.nbHorsDelais).toBe(1);
    // min / max / moyen / médian en jours ouvrés (120 et 300 min intra-journée ouvrée)
    expect(fiche.indicateurs.delaiMinJoursOuvres).toBe(0.08);  // 120/1440 → 0,08
    expect(fiche.indicateurs.delaiMaxJoursOuvres).toBe(0.21);  // 300/1440 = 0,2083 → 0,21
    expect(fiche.indicateurs.delaiMoyenJoursOuvres).toBe(0.15); // 210/1440 = 0,1458 → 0,15
    expect(fiche.indicateurs.delaiMedianJoursOuvres).toBe(0.15);
  });
});

describe('Fiche individuelle — dossiers en cours', () => {
  it('jours ouvrés écoulés, jours de retard (ère actuelle) et dernière action', () => {
    const ouverte = etape({ id: 'e1', dossierId: 'd1', service: 'COMPTABILITE', userId: 'col1',
      dateAffectation: T0, dateDebut: T0, dateFin: null, statut: 'EN_PAIEMENT' });
    const finMesure = new Date(T0.getTime() + 36 * 60 * MIN); // 36 h plus tard (pleine semaine)
    const fiche = calculerDetailCollaborateur([ouverte], PERIODE, OBJECTIFS, {
      nom: 'Test', finMesure,
      filtres: { page: 1, pageEnCours: 1, parPage: 20 },
      derniereActionParDossier: new Map([['d1', { libelle: 'Traitement — COMPTABILITE (EN_PAIEMENT)', date: finMesure.toISOString() }]]),
    });
    const l = fiche.enCours.lignes[0];
    expect(l.joursOuvresEcoules).toBe(1.5);  // 36 h = 1,5 j ouvrés écoulés (720/480)
    expect(l.joursRetardOuvres).toBe(0.5);   // 1,5 − cible 1 j ouvré = 0,5 j ouvré de retard
    expect(l.enRetard).toBe(true);
    expect(l.statut).toBe('EN_PAIEMENT');
    expect(l.derniereAction).toBe('Traitement — COMPTABILITE (EN_PAIEMENT)');
    expect(fiche.indicateurs.nbEnRetardActuellement).toBe(1);
  });

  it('cible ère HISTORIQUE : retard signalé sans jours artificiels (limite affichée)', () => {
    const ouverte = etape({ id: 'e1', dossierId: 'd1', service: 'TECHNIQUE', userId: 'col1',
      dateAffectation: T0, dateDebut: T0, dateFin: null, statut: 'EN_ANALYSE' });
    const finMesure = new Date(T0.getTime() + 36 * 60 * MIN);
    const fiche = calculerDetailCollaborateur([ouverte], PERIODE, OBJECTIFS, {
      nom: 'Test', finMesure, filtres: { page: 1, pageEnCours: 1, parPage: 20 },
    });
    const l = fiche.enCours.lignes[0];
    expect(l.delaiCibleHistoriqueMinutes).toBe(240);
    expect(l.delaiCibleJoursOuvres).toBeNull();
    // Dépassé (360 min calendaires > 240) mais PAS de jours de retard convertis
    expect(l.enRetard).toBe(true);
    expect(l.joursRetardOuvres).toBeNull();
  });
});

describe('Fiche individuelle — filtres', () => {
  const steps = [
    etape({ id: 'e1', dossierId: 'd1', service: 'TECHNIQUE', userId: 'col1',
      dateAffectation: T0, dateDebut: T0, dateFin: new Date(T0.getTime() + 120 * MIN), statut: 'VALIDE' }),
    etape({ id: 'e2', dossierId: 'd2', service: 'ACCUEIL', userId: 'col1',
      dateAffectation: T0, dateDebut: T0, dateFin: new Date(T0.getTime() + 300 * MIN), statut: 'REJETE' }),
    etape({ id: 'e3', dossierId: 'd3', service: 'TECHNIQUE', userId: 'col1',
      dateAffectation: T0, dateDebut: T0, dateFin: null, statut: 'EN_ANALYSE' }),
  ];

  it('filtre par service et par statut', () => {
    const f = calculerDetailCollaborateur(steps, PERIODE, OBJECTIFS,
      OPTIONS({ filtres: { service: 'ACCUEIL', page: 1, pageEnCours: 1, parPage: 20 } }));
    expect(f.traites.total).toBe(1);
    expect(f.traites.lignes[0].dossierId).toBe('d2');
    const f2 = calculerDetailCollaborateur(steps, PERIODE, OBJECTIFS,
      OPTIONS({ filtres: { statut: 'VALIDE', page: 1, pageEnCours: 1, parPage: 20 } }));
    expect(f2.traites.total).toBe(1);
    expect(f2.traites.lignes[0].dossierId).toBe('d1');
  });

  it('filtre « en retard uniquement » et « retournés uniquement »', () => {
    const f = calculerDetailCollaborateur(steps, PERIODE, OBJECTIFS,
      OPTIONS({ filtres: { retardSeulement: true, page: 1, pageEnCours: 1, parPage: 20 } }));
    // Traités : seulement d2 (300 min > 240) ; en cours : d3 n'est pas en retard (36 min? non — ouverte depuis T0 jusqu'à finMesure)
    expect(f.traites.total).toBe(1);
    expect(f.traites.lignes[0].dossierId).toBe('d2');
    const f2 = calculerDetailCollaborateur(steps, PERIODE, OBJECTIFS,
      OPTIONS({ filtres: { retournesSeulement: true, page: 1, pageEnCours: 1, parPage: 20 },
        retoursParDossier: new Map([['d1', 2]]) }));
    expect(f2.traites.total).toBe(1);
    expect(f2.traites.lignes[0].nbRetours).toBe(2);
    expect(f2.indicateurs.nbDossiersRetournes).toBe(1);
  });
});

describe('Fiche individuelle — pagination et données manquantes', () => {
  it('pagine les listes volumineuses (page clampée)', () => {
    const steps = Array.from({ length: 25 }, (_, i) => etape({
      id: `e${i}`, dossierId: `d${i}`, service: 'TECHNIQUE', userId: 'col1',
      dateAffectation: T0, dateDebut: T0, dateFin: new Date(T0.getTime() + (60 + i) * MIN),
      numeroDossier: `REC-2026-${String(i).padStart(4, '0')}`,
    }));
    const f1 = calculerDetailCollaborateur(steps, PERIODE, OBJECTIFS, OPTIONS());
    expect(f1.traites.total).toBe(25);
    expect(f1.traites.pages).toBe(2);
    expect(f1.traites.lignes).toHaveLength(20);
    const f2 = calculerDetailCollaborateur(steps, PERIODE, OBJECTIFS,
      OPTIONS({ filtres: { page: 5, pageEnCours: 1, parPage: 20 } }));
    expect(f2.traites.page).toBe(2); // clampé à la dernière page
    expect(f2.traites.lignes).toHaveLength(5);
  });

  it('signale la prise en charge manquante et l\'assure selon les données', () => {
    const e = etape({ id: 'e1', dossierId: 'd1', service: 'TECHNIQUE', userId: 'col1',
      dateAffectation: T0, dateDebut: null, dateFin: new Date(T0.getTime() + 60 * MIN),
      beneficiaire: 'Rasoa Hanta', assureNom: null });
    const fiche = calculerDetailCollaborateur([e], PERIODE, OBJECTIFS, OPTIONS());
    const l = fiche.traites.lignes[0];
    expect(l.datePriseEnCharge).toBeNull();
    expect(l.donneesManquantes).toContain('date de prise en charge non renseignée (traitement instantané)');
    expect(l.assure).toBe('Rasoa Hanta'); // bénéficiaire du dossier à défaut d'assuré
  });

  it('répartition des dossiers par statut', () => {
    const steps = [
      etape({ id: 'e1', dossierId: 'd1', service: 'TECHNIQUE', userId: 'col1',
        dateAffectation: T0, dateDebut: T0, dateFin: new Date(T0.getTime() + 60 * MIN), statut: 'VALIDE' }),
      etape({ id: 'e2', dossierId: 'd2', service: 'TECHNIQUE', userId: 'col1',
        dateAffectation: T0, dateDebut: T0, dateFin: new Date(T0.getTime() + 90 * MIN), statut: 'VALIDE' }),
      etape({ id: 'e3', dossierId: 'd3', service: 'TECHNIQUE', userId: 'col1',
        dateAffectation: T0, dateDebut: T0, dateFin: null, statut: 'EN_ANALYSE' }),
    ];
    const fiche = calculerDetailCollaborateur(steps, PERIODE, OBJECTIFS, OPTIONS());
    expect(fiche.indicateurs.repartitionStatuts).toEqual([
      { statut: 'VALIDE', nb: 2 },
      { statut: 'EN_ANALYSE', nb: 1 },
    ]);
    // Sociétés disponibles pour le filtre (nom enrichi par la route)
    const avecNom = calculerDetailCollaborateur(steps, PERIODE, OBJECTIFS,
      OPTIONS({ nomsSocietes: new Map([['soc-1', 'Bongrain SA']]) }));
    expect(avecNom.societesDisponibles).toEqual([{ id: 'soc-1', nom: 'Bongrain SA' }]);
  });
});
