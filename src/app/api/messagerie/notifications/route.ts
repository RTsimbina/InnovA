/**
 * GET /api/messagerie/notifications — Supervision du centre de notifications.
 * ────────────────────────────────────────────────────────────────────────────
 * Lecture (module « messagerie » — pare-feu Edge) : toutes les notifications
 * internes (toutes catégories / priorités / destinataires) avec filtres et
 * pagination — l'onglet « Centre de notifications » de la vue Messagerie.
 * Les notifications restent strictement personnelles pour les autres modules :
 * l'API /api/notifications conserve le filtre destinataireId imposé.
 */

import { NextRequest, NextResponse } from 'next/server';
import { checkAuth } from '@/lib/authorize';
import { db } from '@/lib/db';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const authError = await checkAuth(request);
  if (authError) return authError;

  const { searchParams } = new URL(request.url);
  const categorie = searchParams.get('categorie');
  const priorite = searchParams.get('priorite');
  const etat = searchParams.get('etat'); // 'non_lues' | 'archivees' | 'toutes' (défaut : courantes)
  const recherche = searchParams.get('q')?.trim();
  const page = Math.max(1, parseInt(searchParams.get('page') || '1', 10));
  const pageSize = Math.min(100, Math.max(5, parseInt(searchParams.get('pageSize') || '20', 10)));

  const where = {
    ...(categorie ? { categorie } : {}),
    ...(priorite ? { priorite } : {}),
    ...(etat === 'non_lues'
      ? { lue: false, archivee: false }
      : etat === 'archivees'
        ? { archivee: true }
        : etat === 'toutes'
          ? {}
          : { archivee: false }),
    ...(recherche
      ? {
          OR: [
            { titre: { contains: recherche, mode: 'insensitive' as const } },
            { message: { contains: recherche, mode: 'insensitive' as const } },
          ],
        }
      : {}),
  };

  const [total, notifications, nonLues] = await Promise.all([
    db.notification.count({ where }),
    db.notification.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: {
        destinataire: { select: { id: true, nom: true, email: true, role: true } },
      },
    }),
    db.notification.count({ where: { lue: false, archivee: false } }),
  ]);

  return NextResponse.json({ total, page, pageSize, nonLues, notifications });
}
