// ─── Tests du NLU français déterministe (§6 « continuité conversationnelle »,
// §6 « tests d'isolation ») ────────────────────────────────────────────────────
//
// Le NLU ne peut proposer QUE des questions du catalogue du rôle connecté :
// chaque assertion d'intention vérifie le rôle propriétaire de la question.
// Aucune donnée de la base n'est nécessaire : le NLU est purement textuel.

import { describe, it, expect } from 'vitest';
import { analyserMessage, normaliserTexte } from './nlu';
import { questionParId } from './catalog';

describe('normaliserTexte', () => {
  it('minuscules + accents retirés + ponctuation neutralisée', () => {
    expect(normaliserTexte('Combien de DOSSIERS Én-Attente ?')).toBe('combien de dossiers en-attente');
  });
});

describe('intention → question du catalogue (rôle propriétaire)', () => {
  it('DG : « combien de dossiers sont actuellement ouverts ? » → DG_DOSSIERS_OUVERTS', () => {
    const r = analyserMessage('Combien de dossiers sont actuellement ouverts ?', 'DIRECTION_GENERALE');
    expect(r.genre).toBe('INTENTION');
    expect(r.questionId).toBe('DG_DOSSIERS_OUVERTS');
    expect(questionParId(r.questionId!)?.role).toBe('DIRECTION_GENERALE');
    expect((r.confiance ?? 0) >= 0.34).toBe(true);
  });

  it('COMPTABILITE : « combien de factures impayées ce mois-ci ? » → question COMPTA', () => {
    const r = analyserMessage('combien de factures impayées ce mois-ci ?', 'COMPTABILITE');
    expect(r.genre).toBe('INTENTION');
    expect(r.questionId).toMatch(/^COMPTA_/);
    expect(questionParId(r.questionId!)?.role).toBe('COMPTABILITE');
  });

  it('RS : « dossiers en attente dans mon service » → RS_DOSSIERS_ATTENTE', () => {
    const r = analyserMessage('quels dossiers sont en attente dans mon service ?', 'RESPONSABLE_SERVICE');
    expect(r.genre).toBe('INTENTION');
    expect(r.questionId).toBe('RS_DOSSIERS_ATTENTE');
  });

  it('extraction de paramètres : preset ANNEE_COURANTE sur question à PERIODE', () => {
    const r = analyserMessage('activité de la plateforme cette année', 'DIRECTION_GENERALE');
    expect(r.genre).toBe('INTENTION');
    expect(r.questionId).toBe('DG_ACTIVITE_PERIODE');
    expect(r.params?.PERIODE).toBe('ANNEE_COURANTE');
  });
});

describe('questions complémentaires (demande ambiguë — jamais de choix arbitraire)', () => {
  it('mot isolé → AMBIGU avec candidats du rôle uniquement', () => {
    const r = analyserMessage('dossiers', 'RESPONSABLE_SERVICE');
    expect(r.genre).toBe('AMBIGU');
    expect(r.candidats?.length).toBeGreaterThan(0);
    for (const c of r.candidats ?? []) {
      expect(questionParId(c.questionId)?.role).toBe('RESPONSABLE_SERVICE');
    }
  });

  it('aucune fuite : la même phrase pour COMPTABILITE ne propose jamais une question DG', () => {
    const r = analyserMessage('Combien de dossiers sont actuellement ouverts ?', 'COMPTABILITE');
    // score < seuil (la phrase parle de dossiers, pas de factures) → clarification
    expect(r.genre).toBe('AMBIGU');
    for (const c of r.candidats ?? []) {
      expect(questionParId(c.questionId)?.role).toBe('COMPTABILITE');
      expect(c.questionId.startsWith('ADMIN_')).toBe(false);
      expect(c.questionId.startsWith('DG_')).toBe(false);
    }
  });

  it('texte sans correspondance → INCONNU', () => {
    expect(analyserMessage('xyzzy plugh qwerty', 'ACCUEIL').genre).toBe('INCONNU');
  });
});

describe('explications métier (statuts, délais, blocages — déterministes)', () => {
  it('« c\'est quoi le statut en analyse ? » → CONNAISSANCE_STATUT', () => {
    const r = analyserMessage('c\u2019est quoi le statut en analyse ?', 'SANTE');
    expect(r.genre).toBe('CONNAISSANCE_STATUT');
    expect(r.statut).toBe('EN_ANALYSE');
  });

  it('« combien de temps pour un dossier reçu ? » → CONNAISSANCE_STATUT RECU (délai cible)', () => {
    const r = analyserMessage('combien de temps pour un dossier reçu ?', 'ACCUEIL');
    expect(r.genre).toBe('CONNAISSANCE_STATUT');
    expect(r.statut).toBe('RECU');
  });

  it('« pourquoi mon dossier est bloqué ? » → CONNAISSANCE_BLOCAGE', () => {
    const r = analyserMessage('pourquoi mon dossier est bloqué ?', 'TECHNIQUE');
    expect(r.genre).toBe('CONNAISSANCE_BLOCAGE');
    expect(r.blocageCle).toBeTruthy();
  });

  it('« c\u2019est quoi une DIC ? » → blocage DIC_EN_ATTENTE', () => {
    const r = analyserMessage('c\u2019est quoi une DIC en attente ?', 'SANTE');
    expect(r.genre).toBe('CONNAISSANCE_BLOCAGE');
    expect(r.blocageCle).toBe('DIC_EN_ATTENTE');
  });
});

describe('continuité conversationnelle (suivi « et pour … ? »)', () => {
  it('reprend la question précédente avec la nouvelle période', () => {
    const r = analyserMessage('et pour le mois dernier ?', 'DIRECTION_GENERALE', {
      questionId: 'DG_DOSSIERS_OUVERTS',
    });
    expect(r.genre).toBe('SUIVI');
    expect(r.questionId).toBe('DG_DOSSIERS_OUVERTS');
    expect(r.params?.PERIODE).toBe('MOIS_DERNIER');
  });

  it('suit avec un changement de statut', () => {
    const r = analyserMessage('et en comptabilité ?', 'RESPONSABLE_SERVICE', {
      questionId: 'RS_DOSSIERS_ATTENTE',
    });
    expect(r.genre).toBe('SUIVI');
    expect(r.params?.STATUT).toBe('EN_COMPTABILITE');
  });

  it('SANS précédent, un suivi ambigu reste une clarification (pas d\u2019invention)', () => {
    const r = analyserMessage('et pour le mois dernier ?', 'DIRECTION_GENERALE');
    expect(r.genre).toBe('AMBIGU');
  });
});

describe('périodes personnalisées explicites', () => {
  it('dates françaises « du 01/02/2026 au 28/02/2026 » → PERSONNALISEE (ISO)', () => {
    const r = analyserMessage('activité de la plateforme du 01/02/2026 au 28/02/2026', 'DIRECTION_GENERALE', undefined);
    expect(r.genre).toBe('INTENTION');
    expect(r.questionId).toBe('DG_ACTIVITE_PERIODE');
    const [preset, du, au] = (r.params?.PERIODE ?? '').split('|');
    expect(preset).toBe('PERSONNALISEE');
    expect(du).toBe('2026-02-01');
    expect(au).toBe('2026-02-28');
  });
});
