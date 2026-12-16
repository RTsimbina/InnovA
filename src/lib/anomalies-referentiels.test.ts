import { describe, it, expect } from 'vitest';
import {
  TRANSITIONS_ETAT, transitionValide, TYPES_ANOMALIE, TYPE_PAR_CODE,
  rolePeutTraiterService, rolePeutExecuterAction, rolePeutValider,
  ETAT_PAR_ACTION, ACTIONS_DECISION,
} from './anomalies-referentiels';

describe('référentiel des anomalies — audit 16/12/2026 §10-§12', () => {
  it('les états clôturés n\u2019admettent aucune transition', () => {
    expect(TRANSITIONS_ETAT.REGULARISE).toHaveLength(0);
    expect(TRANSITIONS_ETAT.NON_REGULARISABLE).toHaveLength(0);
    expect(transitionValide('REGULARISE', 'A_TRAITER')).toBe(false);
    expect(transitionValide('NON_REGULARISABLE', 'A_TRAITER')).toBe(false);
  });

  it('la régularisation ne passe que par l\u2019étape A_VALIDER', () => {
    expect(transitionValide('A_TRAITER', 'REGULARISE')).toBe(false);
    expect(transitionValide('EN_COURS_VERIFICATION', 'REGULARISE')).toBe(false);
    expect(transitionValide('A_VALIDER', 'REGULARISE')).toBe(true);
    expect(ETAT_PAR_ACTION.VALIDER).toBe('REGULARISE');
  });

  it('chaque type d\u2019anomalie a un service, une priorité et des actions', () => {
    expect(TYPES_ANOMALIE.length).toBeGreaterThanOrEqual(10);
    for (const t of TYPES_ANOMALIE) {
      expect(TYPE_PAR_CODE[t.code]).toBe(t);
      expect(['ACCUEIL', 'TECHNIQUE', 'COMPTABILITE', 'DIRECTION', 'AUDIT']).toContain(t.service);
      expect(['HAUTE', 'MOYENNE', 'BASSE']).toContain(t.priorite);
      expect(t.detail.length).toBeGreaterThan(20);
    }
  });

  it('habilitations par service — ADMINISTRATEUR toujours habilité', () => {
    expect(rolePeutTraiterService('ACCUEIL', 'ACCUEIL')).toBe(true);
    expect(rolePeutTraiterService('ACCUEIL', 'COMPTABILITE')).toBe(false);
    expect(rolePeutTraiterService('COMPTABILITE', 'COMPTABILITE')).toBe(true);
    expect(rolePeutTraiterService('TECHNIQUE', 'TECHNIQUE')).toBe(true);
    expect(rolePeutTraiterService('RESPONSABLE_SERVICE', 'TECHNIQUE')).toBe(true);
    expect(rolePeutTraiterService('SANTE', 'ACCUEIL')).toBe(false);
    expect(rolePeutTraiterService('ADMINISTRATEUR', 'AUDIT')).toBe(true);
    expect(rolePeutTraiterService('DIRECTION_GENERALE', 'ACCUEIL')).toBe(false);
  });

  it('la décision de direction est réservée à la Direction et à l\u2019Administration', () => {
    expect(rolePeutExecuterAction('DIRECTION_GENERALE', 'DECISION_DIRECTION', 'COMPTABILITE')).toBe(true);
    expect(rolePeutExecuterAction('ADMINISTRATEUR', 'DECISION_DIRECTION', 'COMPTABILITE')).toBe(true);
    expect(rolePeutExecuterAction('COMPTABILITE', 'DECISION_DIRECTION', 'COMPTABILITE')).toBe(false);
    expect(rolePeutExecuterAction('ACCUEIL', 'DECISION_DIRECTION', 'ACCUEIL')).toBe(false);
    expect(ACTIONS_DECISION).toEqual(['DECISION_DIRECTION']);
  });

  it('la validation est ouverte à l\u2019Administration, la Direction et au service responsable', () => {
    expect(rolePeutValider('ADMINISTRATEUR', 'ACCUEIL')).toBe(true);
    expect(rolePeutValider('DIRECTION_GENERALE', 'COMPTABILITE')).toBe(true);
    expect(rolePeutValider('ACCUEIL', 'ACCUEIL')).toBe(true);
    expect(rolePeutValider('ACCUEIL', 'COMPTABILITE')).toBe(false);
    expect(rolePeutValider('SANTE', 'ACCUEIL')).toBe(false);
  });

  it('toutes les actions posent un état connu et licite', () => {
    const etats = new Set(Object.values(ETAT_PAR_ACTION));
    for (const e of etats) expect(e).toBeDefined();
    for (const t of TYPES_ANOMALIE) {
      for (const a of t.actions) {
        expect(ETAT_PAR_ACTION[a], `action ${a} du type ${t.code}`).toBeDefined();
      }
    }
  });
});
