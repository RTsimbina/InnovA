import { NextRequest, NextResponse } from 'next/server';
import { lireTokenSession } from '@/lib/jwt-session';
import { db } from '@/lib/db';
import { buildContext } from '@/lib/assistant/context';
import { AssistantError } from '@/lib/assistant/types';
import { verifierSessionUtilisateur } from '@/lib/session-revocation';

// ─── GET /api/assistant/conversations — historique de l'utilisateur ──────────
// Isolation stricte : seules les conversations de l'utilisateur connecté
// (userId dérivé du token signé) sont listées. Aucun contenu métier : titre,
// dates et nombre d'échanges seulement.

export async function GET(request: NextRequest) {
  try {
    const token = await lireTokenSession(request);
    if (!token) {
      return NextResponse.json({ erreur: 'Non authentifié. Veuillez vous reconnecter.' }, { status: 401 });
    }

    const session = await verifierSessionUtilisateur(db, token);
    if (!session.ok) {
      return NextResponse.json({ erreur: session.erreur }, { status: session.statut });
    }

    const ctx = buildContext(token);
    const conversations = await db.assistantConversation.findMany({
      where: { userId: ctx.userId },
      orderBy: { updatedAt: 'desc' },
      take: 50,
      select: {
        id: true,
        titre: true,
        role: true,
        createdAt: true,
        updatedAt: true,
        _count: { select: { messages: true } },
      },
    });

    return NextResponse.json({
      conversations: conversations.map((c) => ({
        id: c.id,
        titre: c.titre,
        role: c.role,
        createdAt: c.createdAt.toISOString(),
        updatedAt: c.updatedAt.toISOString(),
        nbMessages: c._count.messages,
      })),
    });
  } catch (error) {
    if (error instanceof AssistantError) {
      return NextResponse.json({ erreur: error.message }, { status: error.status });
    }
    console.error('[CONVERSATIONS] Erreur GET :', error);
    return NextResponse.json({ erreur: 'Erreur serveur lors du chargement de l\u2019historique.' }, { status: 500 });
  }
}
