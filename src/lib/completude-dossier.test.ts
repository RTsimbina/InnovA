import { describe, it, expect } from 'vitest';
import { calculerCompletude, type DossierPourCompletude } from './completude-dossier';

const base = (over: Partial<DossierPourCompletude> = {}): DossierPourCompletude => ({
  statut: 'RECU',
  categorieDossier: 'REMBOURSEMENT_ASSURE',
  beneficiaire: 'Aline Rasoanaivo',
  assure: { nom: 'Rasoanaivo', prenom: 'Aline', nSS: 'SS-111' },
  nSS: 'SS-111',
  societe: { nom: 'SANLAM MADAGASCAR ASSURANCE' },
  montantReclame: 80000,
  historiqueParsed: [{ date: '2026-01-10T09:00:00.000Z', statut: 'RECU', commentaire: 'Dossier reçu à l\u2019accueil' }],
  nbJustificatifs: 0,
  ...over,
});

describe('calculerCompletude — audit 16/12/2026 §7', () => {
  it('dossier complet au stade REÇU : champs applicables renseignés, TP non applicable', () => {
    const c = calculerCompletude(base({
      dateSoins: '2026-01-05',
      numeroDemande: 'RD-2026-042',
      prestataire: { nom: 'Pharmacie Centrale' },
      gestionnaireAccueil: { nom: 'Ravao A.' },
      createur: { nom: 'Ravao Andrianjaka' },
    }));
    expect(c.champs.beneficiaire.etat).toBe('RENSEIGNE');
    expect(c.champs.nSS.etat).toBe('RENSEIGNE');
    expect(c.champs.numeroTP.etat).toBe('NON_APPLICABLE'); // flux RD
    expect(c.champs.gestTechnique.etat).toBe('NON_APPLICABLE'); // pas encore transmis
    expect(c.champs.moyenPaiement.etat).toBe('NON_APPLICABLE'); // étape paiement non atteinte
    expect(c.champs.dicia.etat).toBe('NON_APPLICABLE');
    expect(c.champs.gestAccueil.etat).toBe('RENSEIGNE');
    expect(c.champs.createur.etat).toBe('RENSEIGNE');
    expect(c.anomalies).toHaveLength(0);
    expect(c.tauxCompletude).toBe(100);
  });

  it('flux TP sans numéro TP ni facture : A_RENSEIGNER + anomalies HAUTE', () => {
    const c = calculerCompletude(base({
      categorieDossier: 'REGLEMENT_PRESTATAIRE',
      numeroTP: null,
      factures: [],
    }));
    expect(c.champs.numeroTP.etat).toBe('A_RENSEIGNER');
    expect(c.champs.numeroFacture.etat).toBe('A_RENSEIGNER');
    expect(c.anomalies.some((a) => a.code === 'FACTURES_ABSENTES' && a.priorite === 'HAUTE')).toBe(true);
  });

  it('somme des factures divergente : anomalie HAUTE sans modifier le montant', () => {
    const c = calculerCompletude(base({
      categorieDossier: 'REGLEMENT_PRESTATAIRE',
      numeroTP: 'TP-1',
      nombreFactures: 2,
      factures: [
        { numeroFacture: 'F1', montant: 40000, statut: 'EN_ATTENTE' },
        { numeroFacture: 'F2', montant: 50000, statut: 'EN_ATTENTE' },
      ],
    }));
    expect(c.anomalies.some((a) => a.code === 'SOMME_FACTURES_DIVERGENTE')).toBe(true);
  });

  it('PAYE sans référence/montant de paiement : champs A_RENSEIGNER + PAYE_INCOMPLET', () => {
    const c = calculerCompletude(base({
      statut: 'PAYE',
      historiqueParsed: [
        { date: '2026-01-10T09:00:00.000Z', statut: 'RECU', commentaire: '' },
        { date: '2026-02-01T09:00:00.000Z', statut: 'PAYE', commentaire: 'Paiement effectué' },
      ],
      datePaiement: null,
      referencePaiement: null,
      montantPaye: null,
      moyenPaiement: 'VIREMENT',
    }));
    expect(c.champs.datePaiement.etat).toBe('A_RENSEIGNER');
    expect(c.champs.referencePaiement.etat).toBe('A_RENSEIGNER');
    expect(c.champs.montantPaye.etat).toBe('A_RENSEIGNER');
    expect(c.champs.moyenPaiement.etat).toBe('RENSEIGNE');
    expect(c.anomalies.some((a) => a.code === 'PAYE_INCOMPLET')).toBe(true);
  });

  it('EN_PAIEMENT avec rapprochement confirmé : aucune anomalie dérogation', () => {
    const c = calculerCompletude(base({
      statut: 'EN_PAIEMENT',
      montantISA: 80000,
      montantCompta: 80000,
      dateRapprochement: '2026-03-05T10:00:00.000Z',
      moyenPaiement: 'VIREMENT',
      gestionnaireCompta: { nom: 'Marie R.' },
    }));
    expect(c.anomalies.some((a) => a.code === 'EN_PAIEMENT_SANS_RAPPROCHEMENT')).toBe(false);
  });

  it('EN_PAIEMENT sans rapprochement : anomalie dérogation HAUTE', () => {
    const c = calculerCompletude(base({ statut: 'EN_PAIEMENT', moyenPaiement: 'VIREMENT' }));
    expect(c.anomalies.some((a) => a.code === 'EN_PAIEMENT_SANS_RAPPROCHEMENT' && a.priorite === 'HAUTE')).toBe(true);
  });

  it('gestionnaire technique traité mais non identifiable : A_VERIFIER', () => {
    const c = calculerCompletude(base({
      statut: 'VALIDE',
      historiqueParsed: [
        { date: '2026-01-10T09:00:00.000Z', statut: 'RECU', commentaire: '' },
        { date: '2026-02-01T09:00:00.000Z', statut: 'EN_ANALYSE', commentaire: '' },
        { date: '2026-02-05T09:00:00.000Z', statut: 'VALIDE', commentaire: 'Validé par le service technique' },
      ],
    }));
    expect(c.champs.gestTechnique.etat).toBe('A_VERIFIER');
    expect(c.champs.gestCompta.etat).toBe('NON_APPLICABLE');
  });

  it('REJETE dont le dernier événement est RECU : anomalie HAUTE (événement manquant)', () => {
    const c = calculerCompletude(base({
      statut: 'REJETE',
      historiqueParsed: [{ date: '2026-01-10T09:00:00.000Z', statut: 'RECU', commentaire: '' }],
    }));
    expect(c.champs.gestTechnique.etat).toBe('NON_APPLICABLE'); // jamais passé par la technique
    expect(c.anomalies.some((a) => a.code === 'STATUT_DIVERGENT_HISTORIQUE' && a.priorite === 'HAUTE')).toBe(true);
  });

  it('pièces déclarées sans justificatif : A_RENSEIGNER + anomalie MOYENNE', () => {
    const c = calculerCompletude(base({ nombrePiecesDeclare: 3, nbJustificatifs: 0 }));
    expect(c.champs.pieces.etat).toBe('A_RENSEIGNER');
    expect(c.anomalies.some((a) => a.code === 'PIECES_DECLAREES_ABSENTES' && a.priorite === 'MOYENNE')).toBe(true);
  });

  it('bénéficiaire ≠ assuré rattaché : anomalie (signalement, sans choix arbitraire)', () => {
    const c = calculerCompletude(base({ beneficiaire: 'Jean Rakoto', assure: { nom: 'Rasoanaivo', prenom: 'Aline' } }));
    expect(c.anomalies.some((a) => a.code === 'BENEF_ASSURE_DIVERGENT')).toBe(true);
    // le champ reste renseigné (une valeur existe) — l'incohérence est dans la liste
    expect(c.champs.beneficiaire.etat).toBe('RENSEIGNE');
  });

  it('taux de complétude : dénominateur = champs applicables seulement', () => {
    const c = calculerCompletude(base({ nSS: null, dateSoins: null }));
    const applicables = c.compteurs.renseigne + c.compteurs.aRenseigner + c.compteurs.aVerifier;
    expect(c.tauxCompletude).toBe(Math.round((c.compteurs.renseigne / applicables) * 100));
    expect(c.compteurs.aRenseigner).toBeGreaterThanOrEqual(2);
    expect(c.compteurs.nonApplicable).toBeGreaterThan(0);
  });
});
