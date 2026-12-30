/**
 * GET /api/messagerie/emails/[id] — Détail d'un e-mail + journal d'événements.
 * ────────────────────────────────────────────────────────────────────────────
 * Retourne le message complet (sans pièces jointes — volume) et sa
 * chronologie CourrielEvenement (MISE_EN_FILE, EN_COURS, ENVOYE, RETRY,
 * ECHEC, RECUPERE, BASCULE_SECOURS, INCERTAIN, BLOQUE, DEBLOQUE,
 * VERIFIE_ENVOYE…) pour l'historique et la journalisation.
 */

import { NextRequest, NextResponse } from 'next/server';
import { checkAuth } from '@/lib/authorize';
import { db } from '@/lib/db';

export const dynamic = 'force-dynamic';

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const authError = await checkAuth(request);
  if (authError) return authError;
  const { id } = await params;

  const courriel = await db.courrielSortant.findUnique({
    where: { id },
    // Pièces jointes et données de template exclus du détail (volume).
    select: {
      id: true,
      destinataires: true,
      destinatairePrincipal: true,
      sujet: true,
      template: true,
      texte: true,
      html: true,
      statut: true,
      tentatives: true,
      maxTentatives: true,
      prochaineTentative: true,
      derniereErreur: true,
      messageId: true,
      priorite: true,
      categorie: true,
      source: true,
      sourceId: true,
      fromPersonnalise: true,
      replyTo: true,
      serveurSmtpId: true,
      serveur: { select: { id: true, nom: true, type: true, hote: true, port: true } },
      incertainDepuis: true,
      cleIdempotence: true,
      createdAt: true,
      updatedAt: true,
      envoyeLe: true,
      evenements: {
        orderBy: { createdAt: 'asc' },
        select: { id: true, type: true, fournisseur: true, message: true, createdAt: true },
      },
    },
  });

  if (!courriel) {
    return NextResponse.json({ erreur: 'E-mail introuvable.' }, { status: 404 });
  }

  return NextResponse.json({ courriel });
}
