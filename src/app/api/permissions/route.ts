/**
 * /api/permissions — Espace unique d'administration des accès (ADMINISTRATEUR).
 * ────────────────────────────────────────────────────────────────────────────
 * GET  ?utilisateurId=… : détail d'un utilisateur interne — niveaux effectifs
 *                         (héritage du rôle + surcharges), surcharges brutes
 *                         et plafonds Edge (pour l'éditeur honnête).
 * GET  (sans paramètre) : liste des utilisateurs internes (hors portails).
 * PUT  { utilisateurId, permissions: { vue: niveau | null } } :
 *      pose / retire les surcharges ; `null` = retour à l'héritage du rôle.
 *      Chaque écriture est journalisée dans le Journal de Bord (règle 6) et
 *      invalide le cache de décision (révocation immédiate — règle 7).
 */

import { NextRequest, NextResponse } from 'next/server';
import { checkAuth } from '@/lib/authorize';
import { db } from '@/lib/db';
import { getUserInfoFromRequest } from '@/lib/audit-log';
import {
  MODULES_PERMISSIONNABLES,
  plafondRole,
  validerSurchargeDemandee,
  type NiveauPermission,
} from '@/lib/modules-permissionnables';
import { niveauxEffectifs, sauvegarderPermissions } from '@/lib/permissions-utilisateur';

const ROLES_EXTERNES = ['PORTAIL_CLIENT', 'CONTACT_ENTREPRISE', 'PRESTATAIRE'];

export async function GET(request: NextRequest) {
  const denied = await checkAuth(request);
  if (denied) return denied;

  const utilisateurId = new URL(request.url).searchParams.get('utilisateurId');

  if (!utilisateurId) {
    const utilisateurs = await db.utilisateur.findMany({
      where: { role: { notIn: ROLES_EXTERNES } },
      select: { id: true, nom: true, email: true, role: true, actif: true, serviceResponsable: true },
      orderBy: [{ role: 'asc' }, { nom: 'asc' }],
    });
    return NextResponse.json({ utilisateurs });
  }

  const utilisateur = await db.utilisateur.findUnique({
    where: { id: utilisateurId },
    select: { id: true, nom: true, email: true, role: true, actif: true, serviceResponsable: true },
  });
  if (!utilisateur) {
    return NextResponse.json({ erreur: 'Utilisateur introuvable.' }, { status: 404 });
  }
  if (ROLES_EXTERNES.includes(utilisateur.role)) {
    return NextResponse.json(
      { erreur: 'Les comptes de portail (externes) sont hors matrice : leur périmètre est régi par l\u2019isolation serveur.' },
      { status: 400 },
    );
  }

  // Surcharges : dictionnaire (vue → niveau) pour l'éditeur + métadonnées de
  // traçabilité (accordée par, date) — l'éditeur distingue alors TOUJOURS
  // l'héritage du rôle d'une surcharge enregistrée (audit 16/12/2026).
  const lignesSurcharges = await db.permissionUtilisateur.findMany({
    where: { utilisateurId },
    select: { vue: true, niveau: true, accordeParId: true, updatedAt: true },
    orderBy: { vue: 'asc' },
  });
  const surcharges: Record<string, NiveauPermission> = {};
  const accordeurIds = [...new Set(lignesSurcharges.map(l => l.accordeParId).filter((v): v is string => Boolean(v)))];
  const accordeurs = accordeurIds.length
    ? (await db.utilisateur.findMany({ where: { id: { in: accordeurIds } }, select: { id: true, nom: true } })) ?? []
    : [];
  const accordeurParId = new Map(accordeurs.map(a => [a.id, a.nom]));
  const surchargesMeta: Record<string, { accordeParNom: string | null; accordeLe: string | null }> = {};
  for (const l of lignesSurcharges) {
    surcharges[l.vue] = l.niveau as NiveauPermission;
    surchargesMeta[l.vue] = {
      accordeParNom: l.accordeParId ? (accordeurParId.get(l.accordeParId) ?? null) : null,
      accordeLe: l.updatedAt.toISOString(),
    };
  }

  const effectifs = await niveauxEffectifs(utilisateur.role, utilisateur.id);

  const plafonds: Record<string, NiveauPermission> = {};
  for (const m of MODULES_PERMISSIONNABLES) plafonds[m.key] = plafondRole(utilisateur.role, m.key);

  return NextResponse.json({ utilisateur, effectifs, surcharges, surchargesMeta, plafonds });
}

export async function PUT(request: NextRequest) {
  const denied = await checkAuth(request);
  if (denied) return denied;

  let corps: { utilisateurId?: string; permissions?: Record<string, string | null> };
  try {
    corps = await request.json();
  } catch {
    return NextResponse.json({ erreur: 'Corps de requête invalide.' }, { status: 400 });
  }

  const utilisateurId = corps.utilisateurId;
  const permissions = corps.permissions;
  if (!utilisateurId || typeof permissions !== 'object' || permissions === null) {
    return NextResponse.json(
      { erreur: 'Champs requis : utilisateurId, permissions ({ vue: niveau | null }).' },
      { status: 400 },
    );
  }

  const cible = await db.utilisateur.findUnique({
    where: { id: utilisateurId },
    select: { id: true, nom: true, email: true, role: true },
  });
  if (!cible) return NextResponse.json({ erreur: 'Utilisateur introuvable.' }, { status: 404 });
  if (ROLES_EXTERNES.includes(cible.role)) {
    return NextResponse.json({ erreur: 'Comptes de portail hors matrice.' }, { status: 400 });
  }

  // Garde anti-auto-verrouillage : l'administrateur ne modifie pas ses propres
  // accès depuis la matrice (il garderait sinon une session aux droits réduits).
  const administrateur = await getUserInfoFromRequest(request);
  if (administrateur.id === utilisateurId) {
    return NextResponse.json(
      { erreur: 'Un administrateur ne peut pas modifier ses propres accès depuis la matrice.' },
      { status: 400 },
    );
  }

  // Validation : clés de modules connues, niveaux du référentiel, plafond
  // Edge du rôle cible (fonction pure partagée — testée unitairement).
  const propres: Record<string, NiveauPermission | null> = {};
  for (const [vue, niveau] of Object.entries(permissions)) {
    const erreur = validerSurchargeDemandee(cible.role, vue, niveau as NiveauPermission | null);
    if (erreur) return NextResponse.json({ erreur }, { status: 400 });
    propres[vue] = niveau as NiveauPermission | null;
  }

  const resultat = await sauvegarderPermissions(
    utilisateurId,
    cible.role,
    propres,
    {
      id: administrateur.id,
      nom: administrateur.nom,
      role: administrateur.role ?? 'ADMINISTRATEUR',
    },
    request,
    cible.nom,
  );

  return NextResponse.json({ ok: true, effectifs: resultat.effectifs });
}
