/**
 * Tests de la validation pure RD (refonte TP/RD — spécification §4).
 * Ces règles sont appliquées côté client pour un retour immédiat ET côté
 * serveur (route POST /api/dossiers) — la fonction est pure, testée seule.
 */
import { describe, it, expect } from 'vitest';
import { validerFormulaireRd } from './validation-rd';

const CTX = { aujourdhui: '2026-12-29' };
const BASE = {
  beneficiaire: 'Rakoto Jean',
  assureId: '',
  societeId: 'soc-1',
  typeDossier: 'CONSULTATION_SIMPLE',
  montant: '150 000',
  dateDemande: '2026-12-29',
  dateSoins: '2026-12-28',
};

describe('validerFormulaireRd — champs obligatoires', () => {
  it('accepte une saisie complète et cohérente', () => {
    const r = validerFormulaireRd(BASE, CTX);
    expect(r.valide).toBe(true);
    expect(r.erreurs).toEqual({});
  });

  it('exige bénéficiaire, souscripteur et type de soins', () => {
    const r = validerFormulaireRd({ ...BASE, beneficiaire: '  ', societeId: '', typeDossier: '' }, CTX);
    expect(r.valide).toBe(false);
    expect(r.erreurs.beneficiaire).toMatch(/obligatoire/);
    expect(r.erreurs.societeId).toMatch(/obligatoire/);
    expect(r.erreurs.typeDossier).toMatch(/obligatoire/);
  });
});

describe('validerFormulaireRd — montant Ariary (format + positivité)', () => {
  it('accepte le format FR avec séparateur de milliers', () => {
    expect(validerFormulaireRd({ ...BASE, montant: '150 000' }, CTX).valide).toBe(true);
  });

  it('refuse un montant vide, non numérique, nul ou négatif', () => {
    expect(validerFormulaireRd({ ...BASE, montant: '' }, CTX).erreurs.montant).toMatch(/obligatoire/);
    expect(validerFormulaireRd({ ...BASE, montant: 'abc' }, CTX).erreurs.montant).toMatch(/invalide/);
    expect(validerFormulaireRd({ ...BASE, montant: '0' }, CTX).erreurs.montant).toMatch(/positif/);
    expect(validerFormulaireRd({ ...BASE, montant: '-500' }, CTX).erreurs.montant).toMatch(/positif|invalide/);
  });
});

describe('validerFormulaireRd — cohérence des dates (spec §7)', () => {
  it('refuse une date de demande dans le futur', () => {
    const r = validerFormulaireRd({ ...BASE, dateDemande: '2026-12-30' }, CTX);
    expect(r.erreurs.dateDemande).toMatch(/futur/);
  });

  it('refuse une date de demande absente', () => {
    const r = validerFormulaireRd({ ...BASE, dateDemande: '' }, CTX);
    expect(r.erreurs.dateDemande).toMatch(/obligatoire/);
  });

  it('refuse une date de soins dans le futur', () => {
    const r = validerFormulaireRd({ ...BASE, dateSoins: '2026-12-30' }, CTX);
    expect(r.erreurs.dateSoins).toMatch(/futur/);
  });

  it('refuse des soins postérieurs à la demande (les soins précèdent le dépôt)', () => {
    // Demande hier, soins aujourd'hui : pas dans le futur, mais postérieurs
    // au dépôt — incohérence distincte du contrôle « futur ».
    const r = validerFormulaireRd({ ...BASE, dateDemande: '2026-12-28', dateSoins: '2026-12-29' }, CTX);
    expect(r.erreurs.dateSoins).toMatch(/postérieure/);
  });

  it('accepte des soins le jour même ou antérieurs', () => {
    expect(validerFormulaireRd({ ...BASE, dateSoins: '2026-12-29' }, CTX).valide).toBe(true);
    expect(validerFormulaireRd({ ...BASE, dateSoins: '2026-12-01' }, CTX).valide).toBe(true);
  });
});
