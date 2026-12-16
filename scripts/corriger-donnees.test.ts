/**
 * Tests — règles de correction contrôlée de l'alignement des données.
 * ────────────────────────────────────────────────────────────────────────────
 * Fonctions PURES de scripts/corriger-donnees.ts (aucune base requise) :
 *   - la preuve comptable exige CONFIRMÉ × CORRESPONDANCE ;
 *   - les corrections restent dans la liste blanche du type d'anomalie ;
 *   - un champ déjà renseigné n'est JAMAIS écrasé ;
 *   - un dossier clôturé (PAYE / REJETE) n'est JAMAIS modifié ;
 *   - le gestionnaire technique n'est attribué QUE sur preuve d'auteur
 *     d'historique certaine (auteurId fiable, ou nom exact unique et actif
 *     du service Technique) ;
 *   - les types sans mécanisme de preuve ne sont jamais planifiés
 *     (intervention humaine — rien n'est inventé).
 */

import { describe, it, expect } from 'vitest';
import {
  estPreuveValide, planifierRapprochement, planifierGestionnaire, normaliserNomComplet,
} from './regles-correction';

const PREUVE_CONFIRMEE = {
  id: 'rapp-1', correspondance: 'CORRESPONDANCE', statutRapprochement: 'CONFIRME',
  montantISA: '1500000.00', montantCompta: '1500000.00',
  referenceISA: 'ISA-2026-001', referenceCompta: 'SAGE-2026-001',
  date: '2026-12-10T09:00:00.000Z',
};

describe('estPreuveValide — le rapprochement doit être CONFIRMÉ × CORRESPONDANCE', () => {
  it('accepte un rapprochement confirmé en correspondance', () => {
    expect(estPreuveValide(PREUVE_CONFIRMEE)).toBe(true);
  });
  it('refuse une simple proposition ou une correspondance partielle', () => {
    expect(estPreuveValide({ ...PREUVE_CONFIRMEE, statutRapprochement: 'PROPOSE' })).toBe(false);
    expect(estPreuveValide({ ...PREUVE_CONFIRMEE, correspondance: 'PARTIELLE' })).toBe(false);
    expect(estPreuveValide({ ...PREUVE_CONFIRMEE, correspondance: 'AUCUNE' })).toBe(false);
  });
  it('refuse une confirmation sans aucun montant (rien à poser)', () => {
    expect(estPreuveValide({ ...PREUVE_CONFIRMEE, montantISA: null, montantCompta: null })).toBe(false);
  });
});

describe('planifierRapprochement — liste blanche, jamais d\u2019écrasement', () => {
  const dossierVide = { montantISA: null, referenceISA: null, montantCompta: null, referenceCompta: null, dateRapprochement: null };

  it('pose uniquement les champs de la liste blanche du type (SOURCE_ISA : ISA seul)', () => {
    const plan = planifierRapprochement('SOURCE_ISA_SANS_MONTANT', 'EN_PAIEMENT', dossierVide, PREUVE_CONFIRMEE);
    expect(plan.ok).toBe(true);
    expect(plan.champs!.map(c => c.champ).sort()).toEqual(['montantISA', 'referenceISA']);
    expect(plan.champs!.find(c => c.champ === 'montantISA')!.nouveau).toBe('1500000.00');
  });

  it('pose les 4 montants/références + la date prouvée pour EN_PAIEMENT_SANS_RAPPROCHEMENT', () => {
    const plan = planifierRapprochement('EN_PAIEMENT_SANS_RAPPROCHEMENT', 'EN_PAIEMENT', dossierVide, PREUVE_CONFIRMEE);
    expect(plan.ok).toBe(true);
    expect(plan.champs!.map(c => c.champ).sort()).toEqual(['dateRapprochement', 'montantCompta', 'montantISA', 'referenceCompta', 'referenceISA']);
    expect(plan.champs!.find(c => c.champ === 'dateRapprochement')!.nouveau).toBe('2026-12-10T09:00:00.000Z');
    expect(plan.preuve).toContain('CONFIRMÉ × CORRESPONDANCE');
  });

  it('JAMAIS d\u2019écrasement : un champ déjà renseigné n\u2019est pas repris dans le plan', () => {
    const plan = planifierRapprochement('EN_PAIEMENT_SANS_RAPPROCHEMENT', 'EN_PAIEMENT', { ...dossierVide, montantISA: '999' }, PREUVE_CONFIRMEE);
    expect(plan.ok).toBe(true);
    expect(plan.champs!.find(c => c.champ === 'montantISA')).toBeUndefined();
    expect(plan.champs!.find(c => c.champ === 'referenceISA')!.nouveau).toBe('ISA-2026-001');
  });

  it('refuse tout dossier clôturé (PAYE / REJETE)', () => {
    for (const statut of ['PAYE', 'REJETE']) {
      const plan = planifierRapprochement('EN_PAIEMENT_SANS_RAPPROCHEMENT', statut, dossierVide, PREUVE_CONFIRMEE);
      expect(plan.ok).toBe(false);
      expect(plan.raison).toContain('clôturé');
    }
  });

  it('refuse un plan sans preuve fiable et refuse un type sans mécanisme de preuve', () => {
    const sansPreuve = { ...PREUVE_CONFIRMEE, statutRapprochement: 'PROPOSE' };
    expect(planifierRapprochement('EN_PAIEMENT_SANS_RAPPROCHEMENT', 'EN_PAIEMENT', dossierVide, sansPreuve).ok).toBe(false);
    // Bénéficiaire/RD/rejets : jamais corrigés automatiquement sans preuve.
    expect(planifierRapprochement('BENEF_ABSENT_REFERENTIEL', 'EN_PAIEMENT', dossierVide, PREUVE_CONFIRMEE).ok).toBe(false);
    expect(planifierRapprochement('STATUT_DIVERGENT_HISTORIQUE', 'REJETE', dossierVide, PREUVE_CONFIRMEE).ok).toBe(false);
  });

  it('signale « rien à compléter » quand tout est déjà renseigné (idempotent)', () => {
    const complet = { montantISA: '1500000.00', referenceISA: 'ISA-2026-001', montantCompta: '1500000.00', referenceCompta: 'SAGE-2026-001', dateRapprochement: '2026-12-10T09:00:00.000Z' };
    const plan = planifierRapprochement('EN_PAIEMENT_SANS_RAPPROCHEMENT', 'EN_PAIEMENT', complet, PREUVE_CONFIRMEE);
    expect(plan.ok).toBe(false);
    expect(plan.raison).toContain('déjà renseignés');
  });
});

describe('planifierGestionnaire — attribution sur preuve d\u2019auteur certaine (référentiel Gestionnaire)', () => {
  const gest = { id: 'gest-tech-1', nom: 'RAKOTO Jean', service: 'TECHNIQUE' };

  it('attribue sur auteurId fiable et actif', () => {
    const plan = planifierGestionnaire('EN_ANALYSE', null, { auteurId: 'u-tech-1', auteurNom: null, date: '2026-01-05T08:00:00.000Z' }, gest);
    expect(plan.ok).toBe(true);
    expect(plan.champs).toEqual([{ champ: 'gestionnaireTechniqueId', ancien: null, nouveau: 'gest-tech-1' }]);
    expect(plan.preuve).toContain('RAKOTO Jean');
  });

  it('attribue sur un nom EXACT unique et actif du service Technique (preuve d\u2019historique)', () => {
    const plan = planifierGestionnaire('EN_ANALYSE', null, { auteurId: null, auteurNom: 'RAKOTO Jean', date: '2026-01-05T08:00:00.000Z' }, gest);
    expect(plan.ok).toBe(true);
    expect(plan.champs![0].nouveau).toBe('gest-tech-1');
  });

  it('refuse un nom ambigu, sans correspondance ou sans service Technique — rien n\u2019est déduit', () => {
    expect(planifierGestionnaire('EN_ANALYSE', null, { auteurId: null, auteurNom: 'RAKOTO Jean', date: '2026-01-05' }, null).ok).toBe(false);
    expect(planifierGestionnaire('EN_ANALYSE', null, { auteurId: null, auteurNom: 'RAKOTO Jean', date: '2026-01-05' }, { id: 'g2', nom: 'RAKOTO Jean', service: 'COMPTABILITE' }).ok).toBe(false);
    // Sans gestionnaire résolu (l'auteurId seul ne suffit pas : le script
    // résout d'abord le nom puis exige une correspondance exacte), refus.
    const refus = planifierGestionnaire('EN_ANALYSE', null, { auteurId: 'autre', auteurNom: null, date: '2026-01-05' }, null);
    expect(refus.ok).toBe(false);
    expect(refus.raison).toContain('référentiel Gestionnaire');
    expect(planifierGestionnaire('EN_ANALYSE', null, { auteurId: null, auteurNom: null, date: '2026-01-05' }, gest).ok).toBe(false);
  });

  it('refuse un gestionnaire déjà renseigné et un dossier clôturé', () => {
    expect(planifierGestionnaire('EN_ANALYSE', 'gest-tech-1', { auteurId: 'u-tech-1', auteurNom: null, date: '2026-01-05' }, gest).ok).toBe(false);
    expect(planifierGestionnaire('PAYE', null, { auteurId: 'u-tech-1', auteurNom: null, date: '2026-01-05' }, gest).ok).toBe(false);
  });
});

describe('normaliserNomComplet — correspondance exacte insensible aux accents', () => {
  it('normalise accents et espaces', () => {
    expect(normaliserNomComplet('Ràkoto', 'Jéan')).toBe(normaliserNomComplet('rakoto', 'jean'));
    expect(normaliserNomComplet('  Rakoto   Jean ', null)).toBe('rakoto jean');
    expect(normaliserNomComplet('Rakoto', 'Jean')).not.toBe('rakoto jean-other');
  });
});
