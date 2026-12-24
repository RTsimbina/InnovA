import { NextRequest, NextResponse } from 'next/server';
import { lireTokenSession } from '@/lib/jwt-session';
import { db } from '@/lib/db';
import { buildContext } from '@/lib/assistant/context';
import { traiterMessageChat } from '@/lib/assistant/conversation';
import { AssistantError } from '@/lib/assistant/types';
import { verifierSessionUtilisateur } from '@/lib/session-revocation';

// ─── POST /api/assistant/chat — orchestrateur conversationnel ────────────────
//
// Message libre en français → garde d'entrée → NLU → moteur déterministe
// (200 questions prédéfinies, périmètre forcé) → persistance de la
// conversation (isolation userId) → reformulation LLM OPTIONNELLE (décorative).
// La sécurité est identique à POST /api/assistant : token signé, révocation
// vérifiée, re-vérification moteur à chaque exécution.

export async function POST(request: NextRequest) {
  try {
    const token = await lireTokenSession(request);
    if (!token) {
      return NextResponse.json({ erreur: 'Non authentifié. Veuillez vous reconnecter.' }, { status: 401 });
    }

    // P1 Révocation : état réel du compte relu en base (actif + version).
    const session = await verifierSessionUtilisateur(db, token);
    if (!session.ok) {
      return NextResponse.json({ erreur: session.erreur }, { status: session.statut });
    }

    let body: { message?: unknown; conversationId?: unknown };
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ erreur: 'Requête invalide.' }, { status: 400 });
    }

    const ctx = buildContext(token);

    // Profil « Responsable de service » : le service réel est relu EN BASE
    // (jamais depuis le client) — purement descriptif, jamais autorisateur.
    const serviceResponsable =
      ctx.role === 'RESPONSABLE_SERVICE'
        ? ((await db.utilisateur.findUnique({
            where: { id: ctx.userId },
            select: { serviceResponsable: true },
          }))?.serviceResponsable ?? null)
        : null;

    const reponse = await traiterMessageChat(ctx, body.message, body.conversationId, serviceResponsable, request);
    return NextResponse.json(reponse);
  } catch (error) {
    if (error instanceof AssistantError) {
      return NextResponse.json({ erreur: error.message }, { status: error.status });
    }
    console.error('[CHAT] Erreur POST :', error);
    return NextResponse.json({ erreur: 'Erreur serveur lors du traitement du message.' }, { status: 500 });
  }
}
