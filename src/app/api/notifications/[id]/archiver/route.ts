/**
 * POST /api/notifications/[id]/archiver — Archivage d'une notification interne.
 * ────────────────────────────────────────────────────────────────────────────
 * Le DESTINATAIRE seul archive ou restaure sa notification (règle identique
 * à « lue » : aucune autre écriture n'existe). L'archivage ne supprime jamais
 * la ligne : la traçabilité est conservée, seule la liste courante masque les
 * archivées (réversibles à la demande).
 */

import { NextRequest, NextResponse } from 'next/server';
import { checkAuth } from '@/lib/authorize';
import { db } from '@/lib/db';
import { parseJsonBody } from '@/lib/validation/parse';
import { archiveNotificationSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const authError = await checkAuth(request);
  if (authError) return authError;

  const userId = request.headers.get('x-user-id');
  if (!userId) {
    return NextResponse.json({ erreur: 'Compte introuvable.' }, { status: 401 });
  }
  const { id } = await params;

  const parsed = await parseJsonBody(request, archiveNotificationSchema);
  if (!parsed.success) return parsed.response;
  const { archivee } = parsed.data;

  // Filtre destinataireId imposé : personne n'archive la notification d'un autre.
  const res = await db.notification.updateMany({
    where: { id, destinataireId: userId },
    data: { archivee, archiveeLe: archivee ? new Date() : null },
  });

  if (res.count === 0) {
    return NextResponse.json(
      { erreur: 'Notification introuvable ou non destinée à ce compte.' },
      { status: 404 },
    );
  }

  return NextResponse.json({ ok: true, archivee });
}
