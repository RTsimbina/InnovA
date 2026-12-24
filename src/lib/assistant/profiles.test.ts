// ─── Tests des profils IA (§2.A + §6 « Tests des profils et permissions ») ───
//
// Règle clé du prompt : les profils sont dérivés du rôle et du service réels,
// et ne constituent JAMAIS un mécanisme d'autorisation. Le test structurel :
// exécuter une question hors rôle reste 403, quel que soit le profil affiché.

import { describe, it, expect } from 'vitest';
import { profilIaDuContexte } from './profiles';
import { executerQuestion } from './engine';
import { AssistantError, type AssistantContext } from './types';

function ctx(role: AssistantContext['role']): AssistantContext {
  return { userId: 'u-test', role, email: 'x@innova.mg', nom: 'Test', assureId: null, societeId: null, prestataireId: null };
}

describe('dérivation des 8 profils IA du prompt', () => {
  it('les profils internes du prompt sont tous dérivés', () => {
    const ids = [
      profilIaDuContexte(ctx('ACCUEIL')).id,            // Assistant ACCUEIL (variante Collaborateur)
      profilIaDuContexte(ctx('SANTE')).id,              // Assistant SANTÉ (variante Collaborateur)
      profilIaDuContexte(ctx('TECHNIQUE')).id,          // Assistant TECHNIQUE (variante Collaborateur)
      profilIaDuContexte(ctx('COMPTABILITE')).id,       // Assistant COMPTABILITÉ (variante Collaborateur)
      profilIaDuContexte(ctx('RESPONSABLE_SERVICE'), 'ACCUEIL').id, // Assistant Responsable de service
      profilIaDuContexte(ctx('DIRECTION_GENERALE')).id, // Assistant Direction Générale
      profilIaDuContexte(ctx('ADMINISTRATEUR')).id,     // Assistant Administrateur
    ];
    for (const id of ids) expect(typeof id).toBe('string');
    expect(profilIaDuContexte(ctx('ACCUEIL')).id).toBe('COLLABORATEUR');
    expect(profilIaDuContexte(ctx('RESPONSABLE_SERVICE')).id).toBe('RESPONSABLE_SERVICE');
    expect(profilIaDuContexte(ctx('DIRECTION_GENERALE')).id).toBe('DIRECTION_GENERALE');
    expect(profilIaDuContexte(ctx('ADMINISTRATEUR')).id).toBe('ADMINISTRATEUR');
    // « Assistant Collaborateur » : les 4 rôles opérationnels partagent la base
    for (const role of ['ACCUEIL', 'SANTE', 'TECHNIQUE', 'COMPTABILITE'] as const) {
      expect(profilIaDuContexte(ctx(role)).id).toBe('COLLABORATEUR');
    }
  });

  it('le profil Responsable de service affiche le service RÉEL relu en base', () => {
    const p = profilIaDuContexte(ctx('RESPONSABLE_SERVICE'), 'CONTROLE_MEDICAL');
    expect(p.libelle).toContain('Contrôle médical');
    expect(p.variante).toBe('CONTROLE_MEDICAL');
    // Sans service résolu : fail-closed descriptif (aucun droit créé pour autant)
    const pNull = profilIaDuContexte(ctx('RESPONSABLE_SERVICE'), null);
    expect(pNull.description).toContain('fail-closed');
  });

  it('chaque profil porte ses limites (l\u2019IA ne remplace jamais les règles métier)', () => {
    for (const role of ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE', 'ACCUEIL', 'SANTE', 'TECHNIQUE', 'COMPTABILITE'] as const) {
      const p = profilIaDuContexte(ctx(role));
      expect(p.limites.length).toBeGreaterThan(0);
      const limites = p.limites.join(' ').toLowerCase();
      expect(limites).toContain('aucune écriture');
      expect(limites).toContain('aucun accès direct à la base');
    }
  });

  it('les rôles externes ont un profil dédié hors des 8 profils internes', () => {
    expect(profilIaDuContexte(ctx('PORTAIL_CLIENT')).id).toBe('EXTERNE');
    expect(profilIaDuContexte(ctx('CONTACT_ENTREPRISE')).id).toBe('EXTERNE');
    expect(profilIaDuContexte(ctx('PRESTATAIRE')).id).toBe('EXTERNE');
  });
});

describe('RÈGLE FONDAMENTALE : le profil ne change JAMAIS l\u2019autorisation', () => {
  it('une question hors rôle reste 403 même si le profil est différent', async () => {
    // ADMIN_DOSSIERS_OUVERTS appartient à ADMINISTRATEUR : une Comptabilité
    // (profil « Collaborateur ») ne peut PAS l'exécuter — le profil n'est
    // consulté nulle part dans la chaîne d'autorisation du moteur.
    await expect(
      executerQuestion(ctx('COMPTABILITE'), 'ADMIN_DOSSIERS_OUVERTS', undefined)
    ).rejects.toThrow(AssistantError);
    await expect(
      executerQuestion(ctx('COMPTABILITE'), 'ADMIN_DOSSIERS_OUVERTS', undefined)
    ).rejects.toMatchObject({ status: 403 });
  });

  it('une question hors rôle reste 403 même pour un profil DG', async () => {
    await expect(
      executerQuestion(ctx('DIRECTION_GENERALE'), 'ADMIN_UTILISATEURS_ACTIFS', undefined)
    ).rejects.toMatchObject({ status: 403 });
  });
});
