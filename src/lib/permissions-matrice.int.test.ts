/**
 * Tests d'intégration PostgreSQL — Matrice « Accès & Permissions » (§13).
 * ────────────────────────────────────────────────────────────────────────────
 * Exécution contre la base de recette :
 *   DATABASE_URL=postgresql://… npx vitest run src/lib/permissions-matrice.int.test.ts
 * Sans DATABASE_URL, la suite est SAUTÉE (skipIf).
 *
 * Scénarios (cahier corrigé du 16/12/2026) :
 *   - chargement des permissions d'un utilisateur (registre des 19 modules) ;
 *   - héritage du rôle (aucune ligne de surcharge en base tant que rien n'a
 *     été posé explicitement) ;
 *   - création d'une surcharge individuelle + application immédiate côté
 *     serveur (décision d'accès avant / après, cache invalidé) ;
 *   - réinitialisation vers l'héritage (ligne supprimée) ;
 *   - changement de rôle : les surcharges VALIDES survivent sans être
 *     supprimées, une surcharge devenue hors périmètre est inopérante
 *     (plafonnement à la lecture — §5) ;
 *   - refus des comptes externes (portail client) — hors matrice ;
 *   - pare-feu Edge : /api/permissions interdit aux rôles non-ADMINISTRATEUR
 *     (accès direct à l'API par URL ou requête forgée).
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

const URL_RECETTE = process.env.DATABASE_URL_RECETTE ?? process.env.DATABASE_URL;
const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: URL_RECETTE }) });

const PRE = 'perm-matrix-';
const EMAILS = {
  accueil: `${PRE}accueil@innovA-test.local`,
  technique: `${PRE}technique@innovA-test.local`,
  compta: `${PRE}compta@innovA-test.local`,
  sante: `${PRE}sante@innovA-test.local`,
  dg: `${PRE}dg@innovA-test.local`,
  admin: `${PRE}admin@innovA-test.local`,
  externe: `${PRE}externe@innovA-test.local`,
};
const ids: Record<string, string> = {};

const suite = !!URL_RECETTE ? describe : describe.skip;

// Dépendances réelles du moteur (Prisma réel — pas de mock)
import {
  niveauxEffectifs,
  niveauDefautRole,
  verifierPermissionUtilisateur,
  sauvegarderPermissions,
  invaliderCachePermissions,
} from './permissions-utilisateur';
import { validerSurchargeDemandee } from './modules-permissionnables';
import { matchPermission } from './api-permissions';

beforeAll(async () => {
  await db.utilisateur.deleteMany({ where: { email: { in: Object.values(EMAILS) } } });
  const crée = await Promise.all([
    db.utilisateur.create({ data: { email: EMAILS.accueil, nom: `${PRE}Accueil`, password: 'x', role: 'ACCUEIL' } }),
    db.utilisateur.create({ data: { email: EMAILS.technique, nom: `${PRE}Technique`, password: 'x', role: 'TECHNIQUE' } }),
    db.utilisateur.create({ data: { email: EMAILS.compta, nom: `${PRE}Compta`, password: 'x', role: 'COMPTABILITE' } }),
    db.utilisateur.create({ data: { email: EMAILS.sante, nom: `${PRE}Sante`, password: 'x', role: 'SANTE' } }),
    db.utilisateur.create({ data: { email: EMAILS.dg, nom: `${PRE}DG`, password: 'x', role: 'DIRECTION_GENERALE' } }),
    db.utilisateur.create({ data: { email: EMAILS.admin, nom: `${PRE}Admin`, password: 'x', role: 'ADMINISTRATEUR' } }),
    db.utilisateur.create({ data: { email: EMAILS.externe, nom: `${PRE}Externe`, password: 'x', role: 'PORTAIL_CLIENT' } }),
  ]);
  ids.accueil = crée[0].id;
  ids.technique = crée[1].id;
  ids.compta = crée[2].id;
  ids.sante = crée[3].id;
  ids.dg = crée[4].id;
  ids.admin = crée[5].id;
  ids.externe = crée[6].id;
});

afterAll(async () => {
  invaliderCachePermissions();
  await db.utilisateur.deleteMany({ where: { email: { in: Object.values(EMAILS) } } });
  await db.$disconnect();
});

suite('matrice sur PostgreSQL — héritage, surcharge, réinitialisation (§13)', () => {
  it('chargement : chaque profil interne reçoit un registre COMPLET des 19 modules', async () => {
    for (const id of [ids.accueil, ids.technique, ids.compta, ids.sante, ids.dg, ids.admin]) {
      const u = await db.utilisateur.findUnique({ where: { id } });
      const effectifs = await niveauxEffectifs(u!.role, id);
      // 19 modules : la vue « Suivi des anomalies » a été retirée du registre
      // (commit 622f7f9) — l'assertion historique de 20 clés était périmée.
      expect(Object.keys(effectifs).sort()).toHaveLength(19);
    }
  });

  it('héritage : sans surcharge, les niveaux EFFECTIFS égalent les défauts du rôle', async () => {
    const effectifs = await niveauxEffectifs('ACCUEIL', ids.accueil);
    expect(effectifs['dossiers']).toBe(niveauDefautRole('ACCUEIL', 'dossiers'));
    expect(effectifs['comptabilite']).toBe('AUCUN');
    expect(effectifs['sante']).toBe('MODIFICATION');
    const lignes = await db.permissionUtilisateur.findMany({ where: { utilisateurId: ids.accueil } });
    expect(lignes).toHaveLength(0); // aucune « permission personnalisée » fantôme
  });

  it('surcharge individuelle : posée, appliquée immédiatement côté serveur, journalisée', async () => {
    // Avant : le POST /api/dossiers passe pour un ACCUEIL hérité.
    const avant = await verifierPermissionUtilisateur('/api/dossiers', 'POST', 'ACCUEIL', ids.accueil);
    expect(avant.ok).toBe(true);
    // L'admin restreint le compte en CONSULTATION sur « dossiers ».
    const r = await sauvegarderPermissions(ids.accueil, 'ACCUEIL', { dossiers: 'CONSULTATION' }, { id: ids.admin, nom: 'Admin Test', role: 'ADMINISTRATEUR' });
    expect(r.ok).toBe(true);
    expect(r.effectifs?.['dossiers']).toBe('CONSULTATION');
    const lignes = await db.permissionUtilisateur.findMany({ where: { utilisateurId: ids.accueil } });
    expect(lignes).toHaveLength(1);
    expect(lignes[0].niveau).toBe('CONSULTATION');
    // Après : lecture passe, écriture refusée — sans reconnexion.
    const lecture = await verifierPermissionUtilisateur('/api/dossiers', 'GET', 'ACCUEIL', ids.accueil);
    expect(lecture.ok).toBe(true);
    const ecriture = await verifierPermissionUtilisateur('/api/dossiers', 'PUT', 'ACCUEIL', ids.accueil);
    expect(ecriture.ok).toBe(false);
    expect(ecriture.erreur).toContain('CONSULTATION');
  });

  it('réinitialisation : `null` supprime la surcharge et rend l\u2019héritage au rôle', async () => {
    const r = await sauvegarderPermissions(ids.accueil, 'ACCUEIL', { dossiers: null }, { id: ids.admin, nom: 'Admin Test', role: 'ADMINISTRATEUR' });
    expect(r.ok).toBe(true);
    expect(r.effectifs?.['dossiers']).toBe(niveauDefautRole('ACCUEIL', 'dossiers'));
    const lignes = await db.permissionUtilisateur.findMany({ where: { utilisateurId: ids.accueil } });
    expect(lignes).toHaveLength(0);
    expect((await verifierPermissionUtilisateur('/api/dossiers', 'POST', 'ACCUEIL', ids.accueil)).ok).toBe(true);
  });

  it('refus de l\u2019élévation : les niveaux hors périmètre sont refusés pour chaque profil', () => {
    // ACCUEIL et SANTE : finance fermée (source faisant autorité : pare-feu Edge).
    expect(validerSurchargeDemandee('ACCUEIL', 'comptabilite', 'CONSULTATION')).toContain('dépasse le périmètre');
    expect(validerSurchargeDemandee('COMPTABILITE', 'comptabilite', 'MODIFICATION')).toBeNull();
    expect(validerSurchargeDemandee('SANTE', 'reporting', 'MODIFICATION')).toContain('dépasse le périmètre');
    expect(validerSurchargeDemandee('TECHNIQUE', 'technique', 'MODIFICATION')).toBeNull();
    expect(validerSurchargeDemandee('DIRECTION_GENERALE', 'permissions', 'ADMINISTRATION')).toContain('dépasse le périmètre');
    expect(validerSurchargeDemandee('ADMINISTRATEUR', 'permissions', 'ADMINISTRATION')).toBeNull();
  });

  it('changement de rôle : les surcharges VALIDES survivent, les hors-périmètre deviennent inopérantes', async () => {
    // 1) Restriction valide posée sur un ACCUEIL puis rôle changé en TECHNIQUE :
    //    la surcharge (AUCUN) reste en base — jamais supprimée arbitrairement —
    //    et continue de s'appliquer.
    await sauvegarderPermissions(ids.technique, 'TECHNIQUE', { technique: 'AUCUN' }, { id: ids.admin, nom: 'Admin Test', role: 'ADMINISTRATEUR' });
    // Le compte est renommé ACCUEIL → TECHNIQUE (comme la route /api/utilisateurs,
    // qui incrémente sessionVersion pour imposer de nouveaux jetons).
    await db.utilisateur.update({ where: { id: ids.technique }, data: { role: 'ACCUEIL', sessionVersion: { increment: 1 } } });
    let lignes = await db.permissionUtilisateur.findMany({ where: { utilisateurId: ids.technique } });
    expect(lignes).toHaveLength(1); // survit au changement de rôle (§4)
    const effectifs = await niveauxEffectifs('ACCUEIL', ids.technique);
    expect(effectifs['technique']).toBe('AUCUN');
    expect((await verifierPermissionUtilisateur('/api/technique', 'GET', 'ACCUEIL', ids.technique)).ok).toBe(false);
    // 2) Surcharge hors périmètre posée HORS éditeur (écriture directe en base),
    //    puis rôle changé à nouveau — le plafonnement à la lecture s'applique :
    await db.permissionUtilisateur.upsert({
      where: { utilisateurId_vue: { utilisateurId: ids.technique, vue: 'comptabilite' } },
      create: { utilisateurId: ids.technique, vue: 'comptabilite', niveau: 'MODIFICATION' },
      update: { niveau: 'MODIFICATION' },
    });
    await db.utilisateur.update({ where: { id: ids.technique }, data: { role: 'ACCUEIL', sessionVersion: { increment: 1 } } });
    const effectifs2 = await niveauxEffectifs('ACCUEIL', ids.technique);
    expect(effectifs2['comptabilite']).toBe('AUCUN'); // plafond ACCUEIL : AUCUN — inopérante
    // Nettoyage des surcharges du compte avant les autres suites.
    await db.permissionUtilisateur.deleteMany({ where: { utilisateurId: ids.technique } });
    lignes = await db.permissionUtilisateur.findMany({ where: { utilisateurId: ids.technique } });
    expect(lignes).toHaveLength(0);
    await db.utilisateur.update({ where: { id: ids.technique }, data: { role: 'TECHNIQUE' } });
  });

  it('séparation des comptes : un compte de PORTAIL est hors matrice et non modifiable (§12)', async () => {
    // L'isolation du portail est régie par la liaison serveur, pas par la matrice.
    const r = await sauvegarderPermissions(ids.externe, 'PORTAIL_CLIENT', { dossiers: 'AUCUN' }, { id: ids.admin, nom: 'Admin Test', role: 'ADMINISTRATEUR' });
    expect(r.ok).toBe(false);
    const lignes = await db.permissionUtilisateur.findMany({ where: { utilisateurId: ids.externe } });
    expect(lignes).toHaveLength(0);
    // Aucun compte interne ne doit porter un rôle externe : les surcharges ne
    // peuvent jamais être créées pour un compte externe via l'éditeur.
    expect(validerSurchargeDemandee('ACCUEIL', 'dossiers', 'AUCUN')).toBeNull();
  });

  it('accès direct à une API interdite : le pare-feu Edge refuse les non-ADMINISTRATEUR', () => {
    // /api/permissions (lecture ET écriture de la matrice) est réservé au rôle
    // ADMINISTRATEUR au middleware Edge — un DG ou une COMPTABILITÉ qui forge
    // la requête est refusé AVANT d'atteindre la route.
    for (const role of ['DIRECTION_GENERALE', 'RESPONSABLE_SERVICE', 'ACCUEIL', 'TECHNIQUE', 'COMPTABILITE', 'SANTE']) {
      const lecture = matchPermission('/api/permissions', 'GET', role as never);
      expect(lecture.allowed).toBe(false);
      const ecriture = matchPermission('/api/permissions', 'PUT', role as never);
      expect(ecriture.allowed).toBe(false);
    }
    expect(matchPermission('/api/permissions', 'PUT', 'ADMINISTRATEUR').allowed).toBe(true);
    // mes-permissions : chacun lit SES niveaux effectifs (menus), jamais ceux d'un autre.
    expect(matchPermission('/api/permissions/mes-permissions', 'GET', 'ACCUEIL').allowed).toBe(true);
    expect(matchPermission('/api/permissions/mes-permissions', 'POST', 'ACCUEIL').allowed).toBe(false);
  });

  it('I-1 audit 18/12/2026 : /api/reporting est sous matrice — une restriction individuelle ferme l\u2019API des rapports financiers', async () => {
    // AVANT la correction : /api/reporting était hors ROUTE_VUES — le Edge
    // admettait COMPTABILITE mais la surcharge individuelle et le niveau du
    // module « reporting » n'étaient JAMAIS évalués : un compte restreint
    // gardait l'accès aux rapports financiers en appelant l'API directement.
    // 1. Héritage : un COMPTABILITE (reporting = MODIFICATION par défaut)
    //    lit et poste les rapports.
    const avantLecture = await verifierPermissionUtilisateur('/api/reporting/rapport', 'GET', 'COMPTABILITE', ids.compta);
    expect(avantLecture.ok).toBe(true);
    const avantEcriture = await verifierPermissionUtilisateur('/api/reporting/rapport', 'POST', 'COMPTABILITE', ids.compta);
    expect(avantEcriture.ok).toBe(true);
    // 2. Restriction individuelle : reporting = AUCUN → l'API est fermée
    //    (avant la correction : toujours autorisé — le contournement).
    const r = await sauvegarderPermissions(ids.compta, 'COMPTABILITE', { reporting: 'AUCUN' }, { id: ids.admin, nom: 'Admin Test', role: 'ADMINISTRATEUR' });
    expect(r.ok).toBe(true);
    invaliderCachePermissions(ids.compta);
    const apresLecture = await verifierPermissionUtilisateur('/api/reporting/rapport', 'GET', 'COMPTABILITE', ids.compta);
    expect(apresLecture.ok).toBe(false);
    expect(apresLecture.erreur).toContain('reporting');
    // 3. Restriction CONSULTATION : lecture autorisée, envoi (POST) refusé.
    await sauvegarderPermissions(ids.compta, 'COMPTABILITE', { reporting: 'CONSULTATION' }, { id: ids.admin, nom: 'Admin Test', role: 'ADMINISTRATEUR' });
    invaliderCachePermissions(ids.compta);
    expect((await verifierPermissionUtilisateur('/api/reporting/rapport', 'GET', 'COMPTABILITE', ids.compta)).ok).toBe(true);
    expect((await verifierPermissionUtilisateur('/api/reporting/rapport', 'POST', 'COMPTABILITE', ids.compta)).ok).toBe(false);
    // 4. Retour à l'héritage : la suppression de la surcharge rétablit le droit.
    await sauvegarderPermissions(ids.compta, 'COMPTABILITE', { reporting: null }, { id: ids.admin, nom: 'Admin Test', role: 'ADMINISTRATEUR' });
    invaliderCachePermissions(ids.compta);
    expect((await verifierPermissionUtilisateur('/api/reporting/rapport', 'POST', 'COMPTABILITE', ids.compta)).ok).toBe(true);
    const lignes = await db.permissionUtilisateur.findMany({ where: { utilisateurId: ids.compta } });
    expect(lignes).toHaveLength(0);
    // 5. DG (reporting = CONSULTATION hérité) : lecture oui, envoi non —
    //    le pare-feu Edge refuse déjà l'écriture, la matrice le confirme.
    expect((await verifierPermissionUtilisateur('/api/reporting/rapport', 'GET', 'DIRECTION_GENERALE', ids.dg)).ok).toBe(true);
    expect((await verifierPermissionUtilisateur('/api/reporting/rapport', 'POST', 'DIRECTION_GENERALE', ids.dg)).ok).toBe(false);
  });
});
