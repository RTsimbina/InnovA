/**
 * Tests de la validation pure TP (refonte TP/RD — spécification §5).
 * Structure de gestion conservée : 1..N factures individuelles sous un numéro
 * TP (généré côté serveur) — chaque facture porte son numéro, sa date
 * (facultative) et son montant ; le montant global EST la somme.
 */
import { describe, it, expect } from 'vitest';
import { validerFormulaireTp, sommeFacturesTp } from './validation-tp';

const CTX = { aujourdhui: '2026-12-29', maintenantIso: '2026-12-29T10:30' };
const BASE = {
  societeId: 'soc-1',
  beneficiaire: 'Famille RAKOTO',
  assureId: '',
  prestataireId: 'p1',
  typeDossier: 'CONSULTATION_SIMPLE',
  dateReceptionHeure: '2026-12-29T10:15',
  dateSoins: '2026-12-28',
  modeFactures: 'MULTIPLE' as const,
  factures: [
    { numeroFacture: 'FAC-001', montant: '150 000', dateFacture: '2026-12-28' },
    { numeroFacture: 'FAC-002', montant: '250 000', dateFacture: '' },
  ],
};

describe('validerFormulaireTp — champs obligatoires', () => {
  it('accepte une saisie complète et cohérente (2 factures)', () => {
    const r = validerFormulaireTp(BASE, CTX);
    expect(r.valide).toBe(true);
    expect(r.erreurs).toEqual({});
  });

  it('exige société, bénéficiaire(s), prestataire du référentiel et type de soins', () => {
    const r = validerFormulaireTp({ ...BASE, societeId: '', beneficiaire: '', prestataireId: '', typeDossier: '' }, CTX);
    expect(r.erreurs.societeId).toMatch(/obligatoire/);
    expect(r.erreurs.beneficiaire).toMatch(/obligatoire/);
    expect(r.erreurs.prestataireId).toMatch(/obligatoire|référentiel/);
    expect(r.erreurs.typeDossier).toMatch(/obligatoire/);
  });
});

describe('validerFormulaireTp — structure de gestion des factures', () => {
  it('exige au moins une facture sous le numéro TP', () => {
    const r = validerFormulaireTp({ ...BASE, factures: [] }, CTX);
    expect(r.erreurs.factures).toMatch(/Au moins une facture/);
  });

  it('exige numéro et montant strictement positif pour chaque facture', () => {
    const r = validerFormulaireTp(
      { ...BASE, factures: [{ numeroFacture: '', montant: '', dateFacture: '' }] },
      CTX
    );
    expect(r.erreurs['facture-0-numero']).toMatch(/obligatoire/);
    expect(r.erreurs['facture-0-montant']).toMatch(/obligatoire/);
  });

  it('refuse un numéro de facture dupliqué dans la saisie (insensible à la casse)', () => {
    const r = validerFormulaireTp(
      {
        ...BASE,
        factures: [
          { numeroFacture: 'FAC-001', montant: '100', dateFacture: '' },
          { numeroFacture: 'fac-001', montant: '200', dateFacture: '' },
        ],
      },
      CTX
    );
    expect(r.erreurs['facture-1-numero']).toMatch(/déjà utilisé/);
  });

  it('refuse un montant de facture négatif ou non numérique', () => {
    const r = validerFormulaireTp(
      { ...BASE, factures: [{ numeroFacture: 'FAC-A', montant: '-5', dateFacture: '' }] },
      CTX
    );
    expect(r.erreurs['facture-0-montant']).toMatch(/positif|invalide/);
    expect(validerFormulaireTp({ ...BASE, factures: [{ numeroFacture: 'FAC-A', montant: 'xx', dateFacture: '' }] }, CTX).erreurs['facture-0-montant']).toMatch(/invalide/);
  });
});

describe('validerFormulaireTp — cohérence des dates', () => {
  it('refuse une réception dans le futur (date ET heure)', () => {
    const r = validerFormulaireTp({ ...BASE, dateReceptionHeure: '2026-12-29T23:59' }, CTX);
    expect(r.erreurs.dateReceptionHeure).toMatch(/futur/);
  });

  it('refuse des soins postérieurs à la réception', () => {
    const r = validerFormulaireTp({ ...BASE, dateSoins: '2026-12-30' }, CTX);
    expect(r.erreurs.dateSoins).toMatch(/futur|postérieure/);
  });

  it('refuse une date de facture dans le futur', () => {
    const r = validerFormulaireTp(
      { ...BASE, factures: [{ numeroFacture: 'FAC-001', montant: '100', dateFacture: '2026-12-30' }] },
      CTX
    );
    expect(r.erreurs['facture-0-date']).toMatch(/futur/);
  });
});

describe('sommeFacturesTp — montant global = somme automatique', () => {
  it('calcule la somme des montants saisis (format FR accepté)', () => {
    expect(sommeFacturesTp(BASE.factures)).toBe(400000);
  });

  it('ignore les montants invalides (comptés comme 0) et arrondit à 2 décimales', () => {
    expect(sommeFacturesTp([
      { numeroFacture: 'A', montant: '10,105', dateFacture: '' },
      { numeroFacture: 'B', montant: '20.107', dateFacture: '' },
      { numeroFacture: 'C', montant: 'erreur', dateFacture: '' },
    ])).toBe(30.21);
  });
});
