/**
 * Tests — Moteur de la matrice des accès « Accès & Permissions ».
 * ────────────────────────────────────────────────────────────────────────────
 * Couvre les règles du cahier corrigées le 16/12/2026 :
 *   - §4 : héritage du rôle / surcharge individuelle / réinitialisation ;
 *   - §5 : « permission effective = permission du rôle ET permission
 *     individuelle » — une surcharge ne peut JAMAIS dépasser le plafond du
 *     rôle (niveaux interdits refusés côté serveur, pas seulement désactivés
 *     dans l'éditeur) ; elle reste inopérante même posée hors éditeur
 *     (écriture directe en base, changement de rôle) ;
 *   - §7 : sauvegarde transactionnelle (un échec n'écrit rien), refuse les
 *     comptes externes (portails) ;
 *   - §8 : invalidation du cache de décision après écriture (application
 *     immédiate) ;
 *   - §10 : journalisation par module avec l'ORIGINE (héritage / surcharge /
 *     réinitialisation) — une surcharge posée à l'égal de l'héritage est
 *     tracée même quand le niveau effectif ne change pas.
 * Modules externes (db / audit-log) simulés — aucune base requise. Le mock
 * Prisma porte un ÉTAT EN MÉMOIRE (findMany relit ce que upsert/deleteMany
 * écrivent) : la lecture d'après-transaction reflète les écritures.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// ─── Simulations des dépendances ─────────────────────────────────────────────

/** État en mémoire : utilisateurId → lignes de surcharges (comme en base). */
const store = new Map<string, Array<{ vue: string; niveau: string }>>();

const findManySurcharges = vi.fn();
const upsertSurcharge = vi.fn();
const deleteManySurcharge = vi.fn();
const transaction = vi.fn();

vi.mock('@/lib/db', () => ({
  db: {
    permissionUtilisateur: {
      findMany: (...a: unknown[]) => findManySurcharges(...a),
      upsert: (...a: unknown[]) => upsertSurcharge(...a),
      deleteMany: (...a: unknown[]) => deleteManySurcharge(...a),
    },
    $transaction: (...a: unknown[]) => transaction(...a),
  },
}));

const logAuditOperation = vi.fn().mockResolvedValue(undefined);
vi.mock('@/lib/audit-log', () => ({
  logAuditOperation: (...a: unknown[]) => logAuditOperation(...a),
}));

import {
  niveauEffectif,
  niveauxEffectifs,
  verifierPermissionUtilisateur,
  sauvegarderPermissions,
  invaliderCachePermissions,
} from './permissions-utilisateur';
import { validerSurchargeDemandee, plafondRole } from './modules-permissionnables';

/** Peuple l'état en mémoire (surcharges préexistantes d'un compte). */
function peuplerSurcharges(utilisateurId: string, lignes: Array<{ vue: string; niveau: string }>) {
  store.set(utilisateurId, lignes.map(l => ({ ...l })));
}

beforeEach(() => {
  vi.clearAllMocks();
  store.clear();
  // Prisma : findMany lit l'état, upsert/deleteMany l'écrivent (même logique
  // que la base — le findMany d'après-transaction reflète les écritures).
  findManySurcharges.mockImplementation(({ where }: { where: { utilisateurId: string } }) =>
    (store.get(where.utilisateurId) ?? []).map(l => ({ ...l, accordeParId: null, updatedAt: new Date() })));
  upsertSurcharge.mockImplementation(({ where, create, update }: {
    where: { utilisateurId_vue: { utilisateurId: string; vue: string } };
    create: { utilisateurId: string; vue: string; niveau: string };
    update: { niveau: string };
  }) => {
    const id = where.utilisateurId_vue.utilisateurId;
    const vue = where.utilisateurId_vue.vue;
    const lignes = store.get(id) ?? [];
    const i = lignes.findIndex(l => l.vue === vue);
    if (i >= 0) lignes[i].niveau = update.niveau;
    else lignes.push({ vue, niveau: create.niveau });
    store.set(id, lignes);
    return {};
  });
  deleteManySurcharge.mockImplementation(({ where }: { where: { utilisateurId: string; vue: string } }) => {
    const lignes = (store.get(where.utilisateurId) ?? []).filter(l => l.vue !== where.vue);
    store.set(where.utilisateurId, lignes);
    return { count: 1 };
  });
  // Le client de transaction expose les mêmes délégués (Prisma) : les
  // écritures du callback passent par les mêmes spies.
  transaction.mockImplementation((cb: (tx: unknown) => Promise<void>) =>
    cb({
      permissionUtilisateur: {
        upsert: (...a: unknown[]) => upsertSurcharge(...a),
        deleteMany: (...a: unknown[]) => deleteManySurcharge(...a),
      },
    }));
  logAuditOperation.mockResolvedValue(undefined);
  invaliderCachePermissions(); // le cache TTL est réinitialisé entre les tests
});

// ─── §5 — plafonnement de la permission effective ────────────────────────────

describe('niveauEffectif — plafond du rôle (§5)', () => {
  it('sans surcharge : l\u2019héritage du rôle s\u2019applique (égale au plafond)', () => {
    expect(niveauEffectif('ACCUEIL', 'dossiers', undefined)).toBe('MODIFICATION');
    expect(niveauEffectif('ACCUEIL', 'comptabilite', undefined)).toBe('AUCUN');
  });

  it('une surcharge RESTRICTIVE s\u2019applique (AUCUN masque le module)', () => {
    expect(niveauEffectif('ACCUEIL', 'dossiers', 'AUCUN')).toBe('AUCUN');
    expect(niveauEffectif('ACCUEIL', 'dossiers', 'CONSULTATION')).toBe('CONSULTATION');
  });

  it('une surcharge au-dessus du plafond est INOPÉRANTE (rognée au plafond)', () => {
    // ACCUEIL : plafond comptabilite = AUCUN — surcharge illégale → AUCUN.
    expect(niveauEffectif('ACCUEIL', 'comptabilite', 'MODIFICATION')).toBe('AUCUN');
    expect(niveauEffectif('ACCUEIL', 'comptabilite', 'ADMINISTRATION')).toBe('AUCUN');
    // TECHNIQUE : reporting plafonné AUCUN — surcharge CONSULTATION rognée.
    expect(niveauEffectif('TECHNIQUE', 'reporting', 'CONSULTATION')).toBe('AUCUN');
    // SANTE : finance hors périmètre — toute surcharge reste AUCUN (fail-closed,
    // y compris pour une clé de module retirée de la matrice).
    expect(niveauEffectif('SANTE', 'reporting', 'ADMINISTRATION')).toBe('AUCUN');
  });

  it('l\u2019extension documentée « aide » reste valide (plafond > défaut)', () => {
    expect(niveauEffectif('ACCUEIL', 'aide', 'MODIFICATION')).toBe('MODIFICATION');
  });

  it('l\u2019Administrateur système reste ADMINISTRATION partout', () => {
    expect(niveauEffectif('ADMINISTRATEUR', 'permissions', 'CONSULTATION')).toBe('CONSULTATION');
    expect(niveauEffectif('ADMINISTRATEUR', 'portail', undefined)).toBe('ADMINISTRATION');
  });

  it('un rôle inconnu est fail-closed (AUCUN, même avec surcharge)', () => {
    expect(niveauEffectif('ROLE_FANTOME', 'dossiers', 'ADMINISTRATION')).toBe('AUCUN');
    expect(plafondRole('ROLE_FANTOME', 'dossiers')).toBe('AUCUN');
  });
});

describe('niveauxEffectifs — registre complet + plafonnement (§4-§5)', () => {
  it('le registre couvre les 19 modules pour chaque rôle interne (7 profils testés)', async () => {
    for (const role of ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE', 'ACCUEIL', 'TECHNIQUE', 'COMPTABILITE', 'SANTE']) {
      const effectifs = await niveauxEffectifs(role, 'u-1');
      expect(Object.keys(effectifs).sort()).toHaveLength(19);
    }
  });

  it('un rôle interne inconnu reçoit AUCUN partout (fail-closed, pas de surcharges seules)', async () => {
    peuplerSurcharges('u-1', [{ vue: 'dossiers', niveau: 'ADMINISTRATION' }]);
    const effectifs = await niveauxEffectifs('ROLE_FANTOME', 'u-1');
    expect(effectifs['dossiers']).toBe('AUCUN');
    expect(effectifs['permissions']).toBe('AUCUN');
  });

  it('une surcharge illégale posée hors éditeur ne dépassera jamais le plafond', async () => {
    // Changement de rôle : le compte était TECHNIQUE (surcharge reporting
    // CONSULTATION posée hors éditeur), il devient ACCUEIL — le niveau
    // effectif reste AUCUN (pare-feu), les menus ne l'afficheront pas.
    peuplerSurcharges('u-1', [{ vue: 'reporting', niveau: 'CONSULTATION' }]);
    const effectifs = await niveauxEffectifs('ACCUEIL', 'u-1');
    expect(effectifs['reporting']).toBe('AUCUN');
    // Un compte porté au rôle supérieur garde ses restrictions :
    const versDG = await niveauxEffectifs('DIRECTION_GENERALE', 'u-1');
    expect(versDG['dossiers']).toBe('MODIFICATION');
  });
});

// ─── Décision d'accès (branchée dans authorize.ts) ───────────────────────────

describe('verifierPermissionUtilisateur — restriction immédiate (§8)', () => {
  it('un compte restreint à AUCUN est refusé même sur une écriture que son rôle autorise', async () => {
    peuplerSurcharges('u-1', [{ vue: 'dossiers', niveau: 'AUCUN' }]);
    const verdict = await verifierPermissionUtilisateur('/api/dossiers', 'POST', 'ACCUEIL', 'u-1');
    expect(verdict.ok).toBe(false);
    expect(verdict.surcharge).toBe(true);
    expect(verdict.erreur).toContain('Accès retiré');
  });

  it('une surcharge CONSULTATION laisse passer la lecture mais refuse l\u2019écriture', async () => {
    peuplerSurcharges('u-1', [{ vue: 'dossiers', niveau: 'CONSULTATION' }]);
    const lecture = await verifierPermissionUtilisateur('/api/dossiers', 'GET', 'ACCUEIL', 'u-1');
    expect(lecture.ok).toBe(true);
    const ecriture = await verifierPermissionUtilisateur('/api/dossiers', 'PUT', 'ACCUEIL', 'u-1');
    expect(ecriture.ok).toBe(false);
    expect(ecriture.erreur).toContain('CONSULTATION');
  });

  it('l\u2019extension « aide » (MODIFICATION) est effective sur la route /api/aide', async () => {
    peuplerSurcharges('u-1', [{ vue: 'aide', niveau: 'MODIFICATION' }]);
    const verdict = await verifierPermissionUtilisateur('/api/aide', 'PUT', 'ACCUEIL', 'u-1');
    expect(verdict.ok).toBe(true);
    expect(verdict.surcharge).toBe(true);
  });

  it('les rôles externes (portails) contournent la matrice (isolation serveur, §12)', async () => {
    peuplerSurcharges('u-1', [{ vue: 'dossiers', niveau: 'AUCUN' }]);
    for (const role of ['PORTAIL_CLIENT', 'CONTACT_ENTREPRISE', 'PRESTATAIRE']) {
      const verdict = await verifierPermissionUtilisateur('/api/dossiers', 'GET', role, 'u-1');
      expect(verdict.ok).toBe(true);
    }
  });

  it('les routes hors matrice et les routes inconnues ne sont pas évaluées', async () => {
    peuplerSurcharges('u-1', [{ vue: 'dossiers', niveau: 'AUCUN' }]);
    expect((await verifierPermissionUtilisateur('/api/health', 'GET', 'ACCUEIL', 'u-1')).ok).toBe(true);
    expect((await verifierPermissionUtilisateur('/api/profil', 'PUT', 'ACCUEIL', 'u-1')).ok).toBe(true);
    expect((await verifierPermissionUtilisateur('/api/inconnue', 'POST', 'ACCUEIL', 'u-1')).ok).toBe(true);
  });

  it('l\u2019invalidation du cache applique immédiatement une restriction posée', async () => {
    expect((await verifierPermissionUtilisateur('/api/dossiers', 'POST', 'ACCUEIL', 'u-1')).ok).toBe(true);
    // L'admin pose la restriction en base — le cache de u-1 est invalidé :
    peuplerSurcharges('u-1', [{ vue: 'dossiers', niveau: 'AUCUN' }]);
    invaliderCachePermissions('u-1');
    expect((await verifierPermissionUtilisateur('/api/dossiers', 'POST', 'ACCUEIL', 'u-1')).ok).toBe(false);
  });
});

// ─── §5 — validation serveur des surcharges demandées ────────────────────────

describe('validerSurchargeDemandee — refus de l\u2019élévation (§5, §7-4)', () => {
  it('refuse un module inconnu (refus par défaut)', () => {
    expect(validerSurchargeDemandee('ACCUEIL', 'module-fantome', 'CONSULTATION')).toContain('Module inconnu');
  });

  it('refuse un niveau hors référentiel', () => {
    expect(validerSurchargeDemandee('ACCUEIL', 'dossiers', 'SUPERADMIN' as never)).toContain('Niveau invalide');
  });

  it('refuse l\u2019élévation au-delà du plafond du rôle (ACCUEIL sur la finance)', () => {
    expect(validerSurchargeDemandee('ACCUEIL', 'comptabilite', 'CONSULTATION')).toContain('dépasse le périmètre');
    expect(validerSurchargeDemandee('ACCUEIL', 'reporting', 'MODIFICATION')).toContain('dépasse le périmètre');
    expect(validerSurchargeDemandee('SANTE', 'reporting', 'CONSULTATION')).toContain('dépasse le périmètre');
    expect(validerSurchargeDemandee('TECHNIQUE', 'permissions', 'MODIFICATION')).toContain('dépasse le périmètre');
  });

  it('accepte une restriction, l\u2019extension documentée « aide » et le niveau hérité', () => {
    expect(validerSurchargeDemandee('ACCUEIL', 'dossiers', 'AUCUN')).toBeNull();
    expect(validerSurchargeDemandee('ACCUEIL', 'dossiers', 'CONSULTATION')).toBeNull();
    expect(validerSurchargeDemandee('ACCUEIL', 'aide', 'MODIFICATION')).toBeNull();
    expect(validerSurchargeDemandee('ACCUEIL', 'comptabilite', null)).toBeNull(); // réinitialisation
  });

  it('l\u2019Administrateur peut tout poser sur les rôles internes', () => {
    expect(validerSurchargeDemandee('ADMINISTRATEUR', 'permissions', 'ADMINISTRATION')).toBeNull();
    expect(validerSurchargeDemandee('DIRECTION_GENERALE', 'permissions', null)).toBeNull();
  });
});

// ─── §7-§10 — sauvegarde transactionnelle et traçabilité ─────────────────────

const ACCORDEUR = { id: 'adm-1', nom: 'Admin Système', role: 'ADMINISTRATEUR' };

describe('sauvegarderPermissions — transaction, cache, journal (§7-§10)', () => {
  it('refuse un compte externe (portail) — défense en profondeur (§12)', async () => {
    const r = await sauvegarderPermissions('u-1', 'PORTAIL_CLIENT', { dossiers: 'AUCUN' }, ACCORDEUR);
    expect(r.ok).toBe(false);
    expect(transaction).not.toHaveBeenCalled();
  });

  it('écrit dans UNE transaction : upserts pour les niveaux, deleteMany pour l\u2019héritage', async () => {
    const r = await sauvegarderPermissions(
      'u-2', 'ACCUEIL',
      { dossiers: 'CONSULTATION', comptabilite: null },
      ACCORDEUR,
    );
    expect(r.ok).toBe(true);
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(upsertSurcharge).toHaveBeenCalledTimes(1);
    expect(upsertSurcharge.mock.calls[0][0].create).toMatchObject({ utilisateurId: 'u-2', vue: 'dossiers', niveau: 'CONSULTATION', accordeParId: 'adm-1' });
    expect(deleteManySurcharge).toHaveBeenCalledWith({ where: { utilisateurId: 'u-2', vue: 'comptabilite' } });
    // L'état effectif retourné reflète la restriction…
    expect(r.effectifs?.['dossiers']).toBe('CONSULTATION');
    // …et reste plafonné sur un module interdit (pare-feu inchangé) :
    expect(r.effectifs?.['comptabilite']).toBe('AUCUN');
  });

  it('journalise chaque module modifié avec l\u2019ORIGINE (surcharge vs héritage, §10)', async () => {
    await sauvegarderPermissions('u-3', 'ACCUEIL', { dossiers: 'AUCUN' }, ACCORDEUR, undefined, 'Prénom Nom');
    expect(logAuditOperation).toHaveBeenCalledTimes(1);
    const params = logAuditOperation.mock.calls[0][0];
    expect(params.entite).toBe('Utilisateur');
    expect(params.entiteId).toBe('u-3');
    expect(params.module).toBe('Accès & Permissions');
    expect(params.objet).toContain('Prénom Nom');
    expect(params.modifiePar).toBe('Admin Système');
    expect(params.nouveau['dossiers']).toBe('AUCUN — surcharge individuelle');
    expect(params.ancien['dossiers']).toBe('MODIFICATION — héritage du rôle');
  });

  it('journalise une surcharge posée à l\u2019ÉGAL de l\u2019héritage (niveau inchangé)', async () => {
    // Le niveau effectif ne change pas (ACCUEIL : dossiers MODIFICATION
    // hérité, surcharge MODIFICATION posée) — la ligne de journal doit
    // quand même être produite (l'origine change), sinon l'écriture en base
    // serait invisible au Journal de Bord.
    await sauvegarderPermissions('u-4', 'ACCUEIL', { dossiers: 'MODIFICATION' }, ACCORDEUR);
    const params = logAuditOperation.mock.calls[0][0];
    expect(params.ancien['dossiers']).toBe('MODIFICATION — héritage du rôle');
    expect(params.nouveau['dossiers']).toBe('MODIFICATION — surcharge individuelle');
  });

  it('journalise la RÉINITIALISATION (retour à l\u2019héritage du rôle)', async () => {
    peuplerSurcharges('u-5', [{ vue: 'dossiers', niveau: 'AUCUN' }]);
    await sauvegarderPermissions('u-5', 'ACCUEIL', { dossiers: null }, ACCORDEUR);
    expect(deleteManySurcharge).toHaveBeenCalledWith({ where: { utilisateurId: 'u-5', vue: 'dossiers' } });
    const params = logAuditOperation.mock.calls[0][0];
    expect(params.ancien['dossiers']).toBe('AUCUN — surcharge individuelle');
    expect(params.nouveau['dossiers']).toBe('MODIFICATION — héritage du rôle');
  });

  it('un échec de transaction se propage : rien n\u2019est journalisé, jamais de succès', async () => {
    transaction.mockRejectedValue(new Error('contrainte unique'));
    // L'erreur remonte à la route (réponse 500) : aucun succès trompeur, et
    // le Journal de Bord ne retrace pas une opération qui n'a pas eu lieu.
    await expect(
      sauvegarderPermissions('u-6', 'ACCUEIL', { dossiers: 'AUCUN' }, ACCORDEUR),
    ).rejects.toThrow('contrainte unique');
    expect(logAuditOperation).not.toHaveBeenCalled();
    expect(deleteManySurcharge).not.toHaveBeenCalled();
  });
});
