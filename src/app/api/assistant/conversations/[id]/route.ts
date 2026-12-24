import { NextRequest, NextResponse } from 'next/server';
import { lireTokenSession } from '@/lib/jwt-session';
import { db } from '@/lib/db';
import { buildContext } from '@/lib/assistant/context';
import { AssistantError } from '@/lib/assistant/types';
import { verifierSessionUtilisateur } from '@/lib/session-revocation';

// ─── GET/DELETE /api/assistant/conversations/[id] — fil d'une conversation ───
// Isolation stricte : la conversation doit appartenir à l'utilisateur connecté
// (userId du token signé). Une conversation d'un autre utilisateur est
// « inconnue » (404, sans oracle d'existence).

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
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
    const { id } = await params;

    const conversation = await db.assistantConversation.findFirst({
      where: { id, userId: ctx.userId },
      select: { id: true, titre: true, role: true, createdAt: true, updatedAt: true },
    });
    if (!conversation) {
      throw new AssistantError('Conversation inconnue ou inaccessible.', 404);
    }

    const messages = await db.assistantMessage.findMany({
      where: { conversationId: conversation.id },
      orderBy: { createdAt: 'asc' },
      take: 200,
      select: { id: true, auteur: true, contenu: true, metadonnees: true, createdAt: true },
    });

    return NextResponse.json({
      conversation: {
        id: conversation.id,
        titre: conversation.titre,
        role: conversation.role,
        createdAt: conversation.createdAt.toISOString(),
        updatedAt: conversation.updatedAt.toISOString(),
      },
      messages: messages.map((m) => ({
        id: m.id,
        auteur: m.auteur,
        contenu: m.contenu,
        metadonnees: m.metadonnees,
        createdAt: m.createdAt.toISOString(),
      })),
    });
  } catch (error) {
    if (error instanceof AssistantError) {
      return NextResponse.json({ erreur: error.message }, { status: error.status });
    }
    console.error('[CONVERSATIONS] Erreur GET [id] :', error);
    return NextResponse.json({ erreur: 'Erreur serveur lors du chargement de la conversation.' }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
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
    const { id } = await params;

    // deleteMany (et pas delete) : la condition userId rend la suppression
    // impossible hors de son propre périmètre — aucun oracle d'existence.
    const supprimees = await db.assistantConversation.deleteMany({ where: { id, userId: ctx.userId } });
    if (supprimees.count === 0) {
      throw new AssistantError('Conversation inconnue ou inaccessible.', 404);
    }
    return NextResponse.json({ supprime: true });
  } catch (error) {
    if (error instanceof AssistantError) {
      return NextResponse.json({ erreur: error.message }, { status: error.status });
    }
    console.error('[CONVERSATIONS] Erreur DELETE [id] :', error);
    return NextResponse.json({ erreur: 'Erreur serveur lors de la suppression.' }, { status: 500 });
  }
}
