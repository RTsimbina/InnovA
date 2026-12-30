/**
 * POST /api/messagerie/serveurs/[id]/tester — Test de connexion SMTP.
 * ────────────────────────────────────────────────────────────────────────────
 * Handshake SMTP complet (connect / EHLO / STARTTLS / AUTH) — AUCUN e-mail
 * n'est envoyé : ce n'est pas un envoi métier, c'est un diagnostic
 * d'infrastructure demandé par un administrateur. Le résultat n'est pas
 * persisté (la surveillance automatique GitHub Actions reste la source de
 * vérité de la santé).
 */

import { NextRequest, NextResponse } from 'next/server';
import { checkAuth } from '@/lib/authorize';
import { db } from '@/lib/db';
import { verifierServeur } from '@/lib/messagerie/livraison';

export const maxDuration = 60;
export const dynamic = 'force-dynamic';

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const authError = await checkAuth(request);
  if (authError) return authError;
  const { id } = await params;

  const serveur = await db.serveurSmtp.findUnique({ where: { id } });
  if (!serveur) {
    return NextResponse.json({ erreur: 'Serveur introuvable.' }, { status: 404 });
  }

  const resultat = await verifierServeur(serveur);
  return NextResponse.json({
    ok: resultat.ok,
    latenceMs: resultat.latenceMs,
    erreur: resultat.erreur ?? null,
  });
}
