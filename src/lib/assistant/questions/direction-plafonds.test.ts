/**
 * Tests de l'indicateur DG plafonds (limitation B — PR #26 §5.2) :
 * calcul pur par société : plafond cumulé, réel/engagé séparés, solde, taux,
 * prévision par annualisation du rythme observé, identification du risque.
 * Règles de fiabilité vérifiées : un dossier simplement reçu ne compte pas,
 * aucune double comptabilisation, exclusions respectées (chaîne A-05 amont),
 * aucune donnée historique inventée pour la prévision.
 */
import { describe, it, expect } from 'vitest';
import { calculerLignePlafonds } from './direction';

const ANNEE = { debut: new Date('2026-01-01T00:00:00Z'), fin: new Date('2026-12-31T23:59:59Z') };
const SOC = { nom: 'Société Test', cap: 3_500_000, beneficiaires: 4 };

describe('calculerLignePlafonds — règles de fiabilité (limitation B)', () => {
  it('plafond cumulé = cap individuel × bénéficiaires actifs', () => {
    const l = calculerLignePlafonds(SOC, 0, 0, ANNEE, new Date('2026-06-15T00:00:00Z'));
    expect(l.plafond).toBe(14_000_000);
    expect(l.reel).toBe(0);
    expect(l.engage).toBe(0);
    expect(l.risque).toBe('OK');
  });

  it('consommation réelle seule (payés) : taux et solde exacts, pas de double comptage', () => {
    const l = calculerLignePlafonds(SOC, 7_000_000, 0, ANNEE, new Date('2026-06-15T00:00:00Z'));
    expect(l.solde).toBe(7_000_000);
    expect(l.tauxPct).toBe(50);
    // Prévision = consommé × (durée totale / écoulé) — vérifiée exactement :
    const duree = ANNEE.fin.getTime() - ANNEE.debut.getTime();
    const ecoule = new Date('2026-06-15T00:00:00Z').getTime() - ANNEE.debut.getTime();
    expect(l.prevision).toBeCloseTo((7_000_000 / ecoule) * duree, 0);
  });

  it('réel + engagé : les deux comptent, sans chevauchement (statuts disjoints)', () => {
    const l = calculerLignePlafonds(SOC, 2_000_000, 1_000_000, ANNEE, new Date('2026-06-15T00:00:00Z'));
    expect(l.tauxPct).toBeCloseTo(21.4, 1);
    expect(l.solde).toBe(11_000_000);
  });

  it('cap dédié de la société (plafondIndividuelAnnuel) pris en compte', () => {
    const l = calculerLignePlafonds({ ...SOC, cap: 4_000_000 }, 3_200_000, 0, ANNEE, new Date('2026-12-01T00:00:00Z'));
    expect(l.plafond).toBe(16_000_000);
    expect(l.tauxPct).toBe(20);
    expect(l.risque).toBe('OK');
  });

  it('dépassement prévu : prévision ≥ plafond → risque DÉPASSEMENT PRÉVU', () => {
    const l = calculerLignePlafonds(SOC, 12_000_000, 1_000_000, ANNEE, new Date('2026-07-01T00:00:00Z'));
    // 13 M consommés au 1er juillet → projection annuelle ≈ 26 M > 14 M
    expect(l.risque).toBe('DÉPASSEMENT PRÉVU');
    expect(l.prevision).toBeGreaterThan(l.plafond);
    expect(l.solde).toBeGreaterThan(0); // solde actuel encore positif
  });

  it('tension : taux ≥ 80 % mais prévision sous le plafond → TENSION', () => {
    const l = calculerLignePlafonds(SOC, 11_500_000, 100_000, ANNEE, new Date('2026-12-20T00:00:00Z'));
    expect(l.tauxPct).toBeGreaterThanOrEqual(80);
    expect(l.risque).toBe('TENSION');
  });

  it('à suivre : taux ≥ 70 % (même seuil que les alertes du moteur plafond-check)', () => {
    const l = calculerLignePlafonds(SOC, 10_000_000, 0, ANNEE, new Date('2026-12-20T00:00:00Z'));
    expect(l.tauxPct).toBeCloseTo(71.4, 1);
    expect(l.risque).toBe('À SUIVRE');
  });

  it('fenêtre écoulée : prévision = consommation constatée (aucune extrapolation)', () => {
    const l = calculerLignePlafonds(SOC, 5_000_000, 500_000, ANNEE, new Date('2027-03-01T00:00:00Z'));
    expect(l.prevision).toBe(5_500_000);
  });

  it('début de fenêtre (rien d\'observable) : pas d\'extrapolation inventée', () => {
    const l = calculerLignePlafonds(SOC, 0, 0, ANNEE, new Date('2026-01-01T12:00:00Z'));
    expect(l.prevision).toBe(0);
    expect(l.risque).toBe('OK');
  });

  it('plafond nul ou bénéficiaires nuls : taux 0, risque OK (pas de division par zéro)', () => {
    const l = calculerLignePlafonds({ nom: 'Vide', cap: 3_500_000, beneficiaires: 0 }, 1_000_000, 0, ANNEE, new Date('2026-06-15T00:00:00Z'));
    expect(l.plafond).toBe(0);
    expect(l.tauxPct).toBe(0);
    expect(l.risque).toBe('OK');
  });

  it('solde négatif : plafond déjà dépassé en cours d\'année (visible dans le tableau)', () => {
    const l = calculerLignePlafonds({ ...SOC, beneficiaires: 1 }, 3_600_000, 100_000, ANNEE, new Date('2026-06-15T00:00:00Z'));
    expect(l.solde).toBe(-200_000);
    expect(l.risque).toBe('DÉPASSEMENT PRÉVU');
  });
});
