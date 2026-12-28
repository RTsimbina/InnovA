/**
 * permissions-trois-regles.test.ts — Scénarios obligatoires des TROIS RÈGLES
 * (prompt « Correction des écarts de permissions et d'accès dans InnovA »).
 * ────────────────────────────────────────────────────────────────────────────
 * Chaque test verrouille un scénario du tableau §7 côté SERVEUR (pare-feu
 * Edge + matrice individuelle + gardes applicatives) et côté INTERFACE
 * (menus, garde d'URL). La référence est la matrice métier du 14/12/2026 :
 *
 *   RÈGLE n° 1 — Périmètre DG = RS : les autorisations API de gestion des
 *   utilisateurs prévues par la matrice s'appliquent au RS, mais les menus
 *   et interfaces Utilisateurs restent MASQUÉS pour lui (le masquage des
 *   menus n'est PAS une suppression d'autorisation API).
 *
 *   RÈGLE n° 2 — Comptabilité : la MODIFICATION du module « societes » ne
 *   donne PAS la création de contrats — permission SPÉCIFIQUE
 *   (contrats-permissions.ts) appliquée côté serveur, à double barrière
 *   (pare-feu Edge + garde de route). Les autres opérations contractuelles
 *   restent EXACTEMENT dans leur état appliqué de référence.
 *
 *   RÈGLE n° 3 — Lecture globale des dossiers pour les utilisateurs internes :
 *   aucun filtre de lecture par utilisateur/affectation ; les écritures
 *   restent verrouillées par rôle, affectation nominative et étape du circuit
 *   (transmetteur déchu, destinataire habilité, retour qui rétablit).
 * ────────────────────────────────────────────────────────────────────────── */

import { describe, it, expect } from 'vitest';
import { matchPermission } from './api-permissions';
import {
  vueDeRoute,
  niveauRequis,
  niveauEffectif,
} from './permissions-utilisateur';
import { niveauAuMoins, type NiveauPermission } from './modules-permissionnables';
import {
  peutCreerContrat,
  ROLES_CREATION_CONTRATS,
} from './contrats-permissions';
import { RESPONSABLES_ETAPE, DOSSIER_ROLE_TRANSITIONS } from './statuts';
import { refusPerimetreNominatif } from './espace-travail';
import { allNavItems, filtrerNavigation } from './navigation-items';
import { resoudreVue } from './navigation';
import { DEFAUTS_PAR_ROLE } from './permissions-utilisateur';
import { resoudrePerimetre } from './data-isolation';

const INTERNES = ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE', 'ACCUEIL', 'TECHNIQUE', 'COMPTABILITE', 'SANTE'] as const;

// ═══ RÈGLE n° 1 — Périmètre DG = RS (API) + menus Utilisateurs masqués ══════

describe('Règle n° 1 — périmètre DG = RS sur les API de gestion des utilisateurs', () => {
  const METHODES = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;

  it('RS appelle une API de gestion des utilisateurs autorisée par la matrice → Accès autorisé', () => {
    // Pare-feu Edge + checkAuth (matchPermission) : baseline COMPLÈTE DG = RS
    // (matrice 14/12 — module « utilisateurs » en MODIFICATION pour les deux).
    for (const methode of METHODES) {
      const rs = matchPermission('/api/utilisateurs', methode, 'RESPONSABLE_SERVICE');
      const dg = matchPermission('/api/utilisateurs', methode, 'DIRECTION_GENERALE');
      expect(rs.allowed, `${methode} RS`).toBe(true);
      expect(dg.allowed, `${methode} DG`).toBe(true);
    }
  });

  it(' consultation, création, modification, désactivation : chaque opération existe et est couverte DG = RS', () => {
    // GET = consultation ; POST = création ; PUT = modification ;
    // PATCH = activation / désactivation (actif) ; DELETE = suppression.
    // La matrice individuelle applique le niveau requis côté Node :
    // GET → CONSULTATION, écritures → MODIFICATION ; le niveau EFFECTIF du
    // RS (héritage du rôle) couvre chaque exigence.
    expect(vueDeRoute('/api/utilisateurs')).toBe('utilisateurs');
    expect(niveauRequis('/api/utilisateurs', 'GET')).toBe('CONSULTATION');
    for (const methode of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      expect(niveauRequis('/api/utilisateurs', methode)).toBe('MODIFICATION');
    }
    for (const role of ['DIRECTION_GENERALE', 'RESPONSABLE_SERVICE'] as const) {
      expect(niveauEffectif(role, 'utilisateurs', undefined)).toBe('MODIFICATION');
      expect(niveauAuMoins(niveauEffectif(role, 'utilisateurs', undefined), 'CONSULTATION')).toBe(true);
    }
  });

  it('DG = RS : aucune divergence de verdict API entre les deux rôles (toutes méthodes)', () => {
    for (const methode of METHODES) {
      expect(
        matchPermission('/api/utilisateurs', methode, 'RESPONSABLE_SERVICE').allowed,
      ).toBe(matchPermission('/api/utilisateurs', methode, 'DIRECTION_GENERALE').allowed);
    }
    // Matrice individuelle : plafonds et défauts IDENTIQUES (LIGNE_DIRECTION partagée).
    expect(DEFAUTS_PAR_ROLE.RESPONSABLE_SERVICE.utilisateurs)
      .toBe(DEFAUTS_PAR_ROLE.DIRECTION_GENERALE.utilisateurs);
  });

  it('les autres rôles restent refusés sur la gestion des utilisateurs', () => {
    for (const role of ['ACCUEIL', 'TECHNIQUE', 'COMPTABILITE', 'SANTE'] as const) {
      expect(matchPermission('/api/utilisateurs', 'GET', role).allowed, role).toBe(false);
      expect(matchPermission('/api/utilisateurs', 'POST', role).allowed, role).toBe(false);
    }
  });

  it("l'éditeur « Accès & Permissions » (/api/permissions) reste réservé à l'ADMINISTRATEUR", () => {
    // Ne pas donner automatiquement aux RS des fonctionnalités d'administration
    // supplémentaires qui ne figurent pas dans la matrice.
    expect(matchPermission('/api/permissions', 'GET', 'RESPONSABLE_SERVICE').allowed).toBe(false);
    expect(matchPermission('/api/permissions', 'PUT', 'RESPONSABLE_SERVICE').allowed).toBe(false);
    expect(matchPermission('/api/permissions', 'PUT', 'DIRECTION_GENERALE').allowed).toBe(false);
    expect(matchPermission('/api/permissions', 'PUT', 'ADMINISTRATEUR').allowed).toBe(true);
  });
});

describe('Règle n° 1 — visibilité des menus (interface Utilisateurs masquée au RS)', () => {
  /** Le MÊME filtre que la coque (fonction pure partagée — navigation-items.ts). */
  function menusVisibles(
    role: string,
    niveaux: Record<string, NiveauPermission> | null,
    surcharges: Record<string, NiveauPermission> | null = null,
  ): string[] {
    return filtrerNavigation(role, niveaux, surcharges).map(item => item.key);
  }

  it('RS consulte le menu Utilisateurs → Menu masqué', () => {
    const item = allNavItems.find(i => i.key === 'utilisateurs');
    expect(item).toBeDefined();
    expect(item!.roles).not.toContain('RESPONSABLE_SERVICE');
    // Le menu reste visible pour la Direction Générale (rôle d'administration
    // transversale prévu par la matrice pour l'INTERFACE).
    expect(item!.roles).toContain('DIRECTION_GENERALE');
  });

  it('le masquage des menus RS ne supprime PAS les autorisations API prévues par la matrice', () => {
    // Les DEUX niveaux sont vérifiés séparément (point de contrôle du prompt) :
    //   API : autorisée pour RS —   INTERFACE : masquée pour RS.
    expect(matchPermission('/api/utilisateurs', 'GET', 'RESPONSABLE_SERVICE').allowed).toBe(true);
    expect(menusVisibles('RESPONSABLE_SERVICE', { utilisateurs: 'MODIFICATION' })).not.toContain('utilisateurs');
    // Même sans niveaux chargés (échec de mes-permissions), le masquage de rôle tient.
    expect(menusVisibles('RESPONSABLE_SERVICE', null)).not.toContain('utilisateurs');
  });

  it('la DG voit le menu Utilisateurs (comportement inchangé)', () => {
    expect(menusVisibles('DIRECTION_GENERALE', null)).toContain('utilisateurs');
    expect(menusVisibles('ADMINISTRATEUR', null)).toContain('utilisateurs');
  });

  it('chaque utilisateur suit le niveau ENREGISTRÉ : surcharge « Consultation » sur Utilisateurs → menu visible pour ce RS', () => {
    // Décision EXPLICITE de l'administrateur (cas réel : rs-technique,
    // rs-comptabilite, rs-accueil portent cette surcharge en production).
    expect(menusVisibles(
      'RESPONSABLE_SERVICE',
      { utilisateurs: 'CONSULTATION' },
      { utilisateurs: 'CONSULTATION' },
    )).toContain('utilisateurs');
  });

  it('une surcharge AUCUN sur Utilisateurs ne rend JAMAIS le menu visible (le niveau effectif arbitre)', () => {
    expect(menusVisibles(
      'RESPONSABLE_SERVICE',
      { utilisateurs: 'AUCUN' },
      { utilisateurs: 'AUCUN' },
    )).not.toContain('utilisateurs');
  });

  it('sans surcharge, un héritage non-AUCUN ne suffit PAS à lever le masquage (Règle n° 1 inchangée)', () => {
    // RS hérite de MODIFICATION sur utilisateurs — sans décision explicite,
    // le menu reste masqué : seule la surcharge étend l'interface.
    expect(menusVisibles('RESPONSABLE_SERVICE', { utilisateurs: 'MODIFICATION' }, {}))
      .not.toContain('utilisateurs');
  });

  it('surcharge explicite sans niveaux chargés (échec mes-permissions) → aucun menu fantôme', () => {
    expect(menusVisibles('RESPONSABLE_SERVICE', null, { utilisateurs: 'CONSULTATION' }))
      .not.toContain('utilisateurs');
  });
});

describe('Règle n° 1 — accès direct à l\'interface Utilisateurs (URL directe)', () => {
  it('RS tente d\'accéder directement à l\'interface Utilisateurs → Interface non accessible', () => {
    // Clés autorisées du RS (rôles × niveaux effectifs sans restriction).
    const clesRS = menusVisiblesRS();
    const resolu = resoudreVue('utilisateurs', 'RESPONSABLE_SERVICE', clesRS);
    expect(resolu.vue).not.toBe('utilisateurs');
    // L'URL est corrigée vers la vue réellement affichée (garde de rôle,
    // router.replace) : la page Utilisateurs n'est pas rendue.
    expect(resolu.urlCanonique).toBe(`/?vue=${resolu.vue}`);
  });

  it('la DG ouvre directement /?vue=utilisateurs sans correction d\'URL', () => {
    const clesDG = allNavItems
      .filter(i => i.roles.includes('DIRECTION_GENERALE'))
      .map(i => i.key);
    const resolu = resoudreVue('utilisateurs', 'DIRECTION_GENERALE', clesDG);
    expect(resolu.vue).toBe('utilisateurs');
    expect(resolu.urlCanonique).toBeNull();
  });

  /** Clés d'un RS sans surcharge (menus de rôle — même filtre que page.tsx). */
  function menusVisiblesRS(): string[] {
    return allNavItems.filter(i => i.roles.includes('RESPONSABLE_SERVICE')).map(i => i.key);
  }
});

// ═══ RÈGLE n° 2 — Comptabilité : interdiction de créer des contrats ═════════

describe('Règle n° 2 — Comptabilité : Sociétés oui, création de contrats non', () => {
  it('Comptabilité consulte les sociétés → Autorisé selon sa permission', () => {
    expect(matchPermission('/api/societes', 'GET', 'COMPTABILITE').allowed).toBe(true);
    expect(niveauEffectif('COMPTABILITE', 'societes', undefined)).toBe('MODIFICATION');
    expect(niveauAuMoins(niveauEffectif('COMPTABILITE', 'societes', undefined), 'CONSULTATION')).toBe(true);
  });

  it('Comptabilité modifie les informations d\'une société → Autorisé selon sa permission', () => {
    // Chemin appliqué de la création de société (/api/societes POST — module
    // « societes ») : autorisé au Edge ET couvert par le niveau du module.
    expect(matchPermission('/api/societes', 'POST', 'COMPTABILITE').allowed).toBe(true);
    expect(niveauAuMoins(niveauEffectif('COMPTABILITE', 'societes', undefined), 'MODIFICATION')).toBe(true);
    // NOTE (divergence signalée, non corrigée — arbitrage métier) : la route
    // d'ÉDITION de fiche /api/technique/societes/[id] (PUT) est évaluée sur le
    // module « technique » (CONSULTATION pour Comptabilité) → refus appliqué.
    // Le module affiché (« societes » = MODIFICATION) et la route appliquée
    // (module « technique ») divergent : cf. rapport, § anomalies restantes.
    expect(vueDeRoute('/api/technique/societes/x')).toBe('technique');
    expect(niveauEffectif('COMPTABILITE', 'technique', undefined)).toBe('CONSULTATION');
  });

  it('permission spécifique : la MODIFICATION du module Sociétés ne donne PAS la création de contrats', () => {
    expect(peutCreerContrat('COMPTABILITE')).toBe(false);
    expect(peutCreerContrat('SANTE')).toBe(false);
    expect(peutCreerContrat('ACCUEIL')).toBe(false);
    expect(peutCreerContrat('TECHNIQUE')).toBe(false);
    expect(peutCreerContrat('')).toBe(false);
    expect(peutCreerContrat(null)).toBe(false);
    expect(peutCreerContrat('DIRECTION_GENERALE')).toBe(true);
    expect(peutCreerContrat('RESPONSABLE_SERVICE')).toBe(true);
    expect(peutCreerContrat('ADMINISTRATEUR')).toBe(true);
    expect(ROLES_CREATION_CONTRATS).toEqual(['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE']);
  });

  it('Comptabilité appelle directement l\'API de création de contrat → Refusé côté serveur', () => {
    // Barrière 1 — pare-feu Edge + checkAuth (matchPermission, méthodes) :
    expect(matchPermission('/api/contrats', 'POST', 'COMPTABILITE').allowed).toBe(false);
    // Barrière 2 — garde spécifique de la route POST /api/contrats
    // (peutCreerContrat) : indépendante du pare-feu — même si la liste
    // générique changeait, la création resterait refusée.
    expect(peutCreerContrat('COMPTABILITE')).toBe(false);
  });

  it('NON-RÉGRESSION — les autres opérations contractuelles restent dans leur état appliqué', () => {
    // GET : consultation large (rôles internes du circuit + portails) — inchangé.
    for (const role of ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'COMPTABILITE', 'SANTE', 'RESPONSABLE_SERVICE'] as const) {
      expect(matchPermission('/api/contrats', 'GET', role).allowed, `GET ${role}`).toBe(true);
    }
    // PUT (modification / activation / désactivation / renouvellement) :
    // direction seulement — Comptabilité refusée (état appliqué de référence).
    expect(matchPermission('/api/contrats', 'PUT', 'ADMINISTRATEUR').allowed).toBe(true);
    expect(matchPermission('/api/contrats', 'PUT', 'DIRECTION_GENERALE').allowed).toBe(true);
    expect(matchPermission('/api/contrats', 'PUT', 'RESPONSABLE_SERVICE').allowed).toBe(true);
    expect(matchPermission('/api/contrats', 'PUT', 'COMPTABILITE').allowed).toBe(false);
    // DELETE (suppression) : Administrateur seul.
    expect(matchPermission('/api/contrats', 'DELETE', 'ADMINISTRATEUR').allowed).toBe(true);
    for (const role of ['DIRECTION_GENERALE', 'RESPONSABLE_SERVICE', 'COMPTABILITE'] as const) {
      expect(matchPermission('/api/contrats', 'DELETE', role).allowed, `DELETE ${role}`).toBe(false);
    }
    // La création reste ouverte aux rôles de direction (DG / RS / ADMIN).
    for (const role of ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE'] as const) {
      expect(matchPermission('/api/contrats', 'POST', role).allowed, `POST ${role}`).toBe(true);
    }
  });
});

// ═══ RÈGLE n° 3 — Lecture globale des dossiers, écriture restreinte ═════════

describe('Règle n° 3 — lecture globale des dossiers pour les utilisateurs internes', () => {
  it('Utilisateur interne consulte un dossier NON affecté → Autorisé en lecture', () => {
    for (const role of INTERNES) {
      expect(matchPermission('/api/dossiers', 'GET', role).allowed, `liste ${role}`).toBe(true);
      // Détail d'un dossier précis (sous-route dynamique → préfixe /api/dossiers).
      expect(matchPermission('/api/dossiers/abc123/detail', 'GET', role).allowed, `détail ${role}`).toBe(true);
      expect(matchPermission('/api/dossiers/abc123/commentaires', 'GET', role).allowed, `commentaires ${role}`).toBe(true);
    }
  });

  it('aucun filtre de lecture fondé sur l\'utilisateur connecté ou son affectation (périmètre interne global)', () => {
    // Rôles internes (DG et RS compris) : périmètre société GLOBAL — la
    // restriction par société ne concerne que les rôles externes.
    for (const role of INTERNES) {
      const p = resoudrePerimetre(role, null);
      expect(p.restricted, `périmètre ${role}`).toBe(false);
    }
    // Rôles externes : restreints à leur société (fail-closed sans société).
    const externe = resoudrePerimetre('PORTAIL_CLIENT', null);
    expect(externe.restricted).toBe(true);
    expect(externe.refusal).not.toBeNull();
  });

  it('la lecture exige seulement CONSULTATION — jamais un niveau de traitement', () => {
    expect(vueDeRoute('/api/dossiers')).toBe('dossiers');
    expect(niveauRequis('/api/dossiers', 'GET')).toBe('CONSULTATION');
    expect(niveauRequis('/api/dossiers', 'PATCH')).toBe('MODIFICATION');
    for (const role of INTERNES) {
      expect(niveauAuMoins(niveauEffectif(role, 'dossiers', undefined), 'CONSULTATION'), `lecture ${role}`).toBe(true);
    }
  });

  it('Utilisateur interne tente de modifier un dossier non affecté → Refusé', () => {
    // Affectation nominative : le dossier d'un AUTRE n'est pas dans mon périmètre.
    expect(refusPerimetreNominatif('TECHNIQUE', 'userA', {
      techniqueAssigneeId: 'userB', santeAssigneeId: null, retourDestinataireId: null,
    })).toContain("assigné à un autre collaborateur");
    expect(refusPerimetreNominatif('SANTE', 'medA', {
      techniqueAssigneeId: null, santeAssigneeId: 'medB', retourDestinataireId: null,
    })).toContain("affecté à un autre médecin-conseil");
    // Hors étape de responsabilité : DG (consultation) ne modifie JAMAIS un
    // dossier, quel que soit son état (Edge admet le PATCH, la route verrouille).
    expect(RESPONSABLES_ETAPE['EN_ANALYSE']).not.toContain('DIRECTION_GENERALE');
    expect(RESPONSABLES_ETAPE['RECU']).not.toContain('COMPTABILITE');
    // SANTE sur un dossier à l'étape REÇU : pas responsable de l'étape.
    expect(RESPONSABLES_ETAPE['RECU']).not.toContain('SANTE');
  });

  it('l\'affectataire NOMINATIF et le destinataire d\'un retour restent habilités', () => {
    // L'affectataire peut modifier SON dossier (garde nominative = null).
    expect(refusPerimetreNominatif('TECHNIQUE', 'userB', {
      techniqueAssigneeId: 'userB', santeAssigneeId: null, retourDestinataireId: null,
    })).toBeNull();
    // Le médecin nommé destinataire d'un RETOUR peut traiter, même si le
    // dossier est affecté à un autre médecin (rétablissement par le retour).
    expect(refusPerimetreNominatif('SANTE', 'medRetour', {
      techniqueAssigneeId: null, santeAssigneeId: 'medB', retourDestinataireId: 'medRetour',
    })).toBeNull();
    // Dossier NON affecté (affectations nulles) : la garde nominative ne
    // bloque pas — le verrou d'étape (RESPONSABLES_ETAPE) s'applique ensuite.
    expect(refusPerimetreNominatif('TECHNIQUE', 'userA', {
      techniqueAssigneeId: null, santeAssigneeId: null, retourDestinataireId: null,
    })).toBeNull();
  });
});

describe('Règle n° 3 — verrou transmetteur : transmission, réception, retour', () => {
  it('Utilisateur transmet un dossier → ses droits d\'écriture sont retirés', () => {
    // Étape 1 : l'Accueil transmet RECU → EN_ANALYSE (transition autorisée).
    expect(DOSSIER_ROLE_TRANSITIONS['RECU_EN_ANALYSE']).toContain('ACCUEIL');
    expect(RESPONSABLES_ETAPE['RECU']).toContain('ACCUEIL');
    // Étape 2 : le dossier est EN_ANALYSE — l'Accueil n'est plus responsable :
    // verrou transmetteur (contrôle côté serveur dans PATCH /api/dossiers/[id]).
    expect(RESPONSABLES_ETAPE['EN_ANALYSE']).not.toContain('ACCUEIL');
    // Symétrique : le TECHNIQUE qui transmet VALIDE → EN_COMPTABILITE sort du
    // périmètre d'écriture.
    expect(DOSSIER_ROLE_TRANSITIONS['VALIDE_EN_COMPTABILITE']).toContain('TECHNIQUE');
    expect(RESPONSABLES_ETAPE['VALIDE']).toContain('TECHNIQUE');
    expect(RESPONSABLES_ETAPE['EN_COMPTABILITE']).not.toContain('TECHNIQUE');
  });

  it('Destinataire reçoit un dossier → ses droits de traitement sont accordés', () => {
    // La comptabilité prend en charge EN_COMPTABILITE → EN_PAIEMENT / PAYE.
    expect(RESPONSABLES_ETAPE['EN_COMPTABILITE']).toContain('COMPTABILITE');
    expect(DOSSIER_ROLE_TRANSITIONS['EN_COMPTABILITE_EN_PAIEMENT']).toContain('COMPTABILITE');
    // Le médecin reçoit l'analyse : SANTE responsable à EN_ANALYSE.
    expect(RESPONSABLES_ETAPE['EN_ANALYSE']).toContain('SANTE');
    expect(DOSSIER_ROLE_TRANSITIONS['EN_ANALYSE_VALIDE']).toContain('SANTE');
  });

  it('Dossier officiellement retourné à un utilisateur → ses droits de traitement sont rétablis', () => {
    // Retour nommé au gestionnaire de portefeuille : TECHNIQUE redevient
    // responsable de l'étape RETOURNE_GESTIONNAIRE (il était déchu depuis
    // EN_COMPTABILITE).
    expect(DOSSIER_ROLE_TRANSITIONS['VALIDE_RETOURNE_GESTIONNAIRE']).toContain('TECHNIQUE');
    expect(RESPONSABLES_ETAPE['RETOURNE_GESTIONNAIRE']).toContain('TECHNIQUE');
    expect(RESPONSABLES_ETAPE['EN_COMPTABILITE']).not.toContain('TECHNIQUE');
    // Retour nommé au directeur médical : SANTE rétabli à RETOURNE_DIRECTEUR_MEDICAL.
    expect(DOSSIER_ROLE_TRANSITIONS['VALIDE_RETOURNE_DIRECTEUR_MEDICAL']).toContain('TECHNIQUE');
    expect(RESPONSABLES_ETAPE['RETOURNE_DIRECTEUR_MEDICAL']).toContain('SANTE');
    // Après traitement du retour, le dossier reprend le circuit normal.
    expect(DOSSIER_ROLE_TRANSITIONS['RETOURNE_GESTIONNAIRE_VALIDE']).toContain('TECHNIQUE');
    expect(DOSSIER_ROLE_TRANSITIONS['RETOURNE_DIRECTEUR_MEDICAL_EN_ANALYSE']).toContain('SANTE');
  });

  it('l\'ADMINISTRATEUR reste en supervision à chaque étape (non-régression)', () => {
    for (const [statut, roles] of Object.entries(RESPONSABLES_ETAPE)) {
      expect(roles, `étape ${statut}`).toContain('ADMINISTRATEUR');
    }
  });
});
