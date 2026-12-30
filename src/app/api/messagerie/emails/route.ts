/**
 * GET /api/messagerie/emails — Supervision de la file d'attente et du journal.
 * ────────────────────────────────────────────────────────────────────────────
 * Liste paginée des e-mails (CourrielSortant) avec filtres statut / catégorie
 * / destinataire / recherche sujet ; inclut les nouveaux états INCERTAIN et
 * BLOQUE du service de messagerie. Lecture seule : les actions passent par
 * /api/messagerie/emails/[id]/action.
 */

import { NextRequest, NextResponse } from 'next/server';
import { checkAuth } from '@/lib/authorize';
import { db } from '@/lib/db';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const authError = await checkAuth(request);
  if (authError) return authError;

  const { searchParams } = new URL(request.url);
  const statut = searchParams.get('statut');
  const categorie = searchParams.get('categorie');
  const destinataire = searchParams.get('destinataire')?.trim();
  const recherche = searchParams.get('q')?.trim();
  const page = Math.max(1, parseInt(searchParams.get('page') || '1', 10));
  const pageSize = Math.min(100, Math.max(5, parseInt(searchParams.get('pageSize') || '20', 10)));

  const where = {
    ...(statut ? { statut } : {}),
    ...(categorie ? { categorie } : {}),
    ...(destinataire ? { destinatairePrincipal: { contains: destinataire, mode: 'insensitive' as const } } : {}),
    ...(recherche ? { sujet: { contains: recherche, mode: 'insensitive' as const } } : {}),
  };

  const [total, courriels] = await Promise.all([
    db.courrielSortant.count({ where }),
    db.courrielSortant.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: {
        id: true,
        destinatairePrincipal: true,
        destinataires: true,
        sujet: true,
        statut: true,
        tentatives: true,
        maxTentatives: true,
        prochaineTentative: true,
        derniereErreur: true,
        messageId: true,
        priorite: true,
        categorie: true,
        source: true,
        serveurSmtpId: true,
        serveur: { select: { nom: true, type: true } },
        incertainDepuis: true,
        cleIdempotence: true,
        createdAt: true,
        updatedAt: true,
        envoyeLe: true,
      },
    }),
  ]);

  return NextResponse.json({ total, page, pageSize, courriels });
}
