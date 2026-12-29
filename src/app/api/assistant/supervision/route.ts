import { NextRequest, NextResponse } from 'next/server';
import { lireTokenSession } from '@/lib/jwt-session';
import { db } from '@/lib/db';
import { buildContext } from '@/lib/assistant/context';
import { CATALOGUE, questionsDuRole } from '@/lib/assistant/catalog';
import { profilIaDuContexte } from '@/lib/assistant/profiles';
import { getRateLimitStatus } from '@/lib/rate-limit';
import { AssistantError } from '@/lib/assistant/types';
import { verifierSessionUtilisateur } from '@/lib/session-revocation';

// ─── GET /api/assistant/supervision — supervision IA (§2.B) ──────────────────
//
// ADMINISTRATEUR : état du canal LLM (configuré ou non — JAMAIS de valeur de
// clé), quota du jour (lecture SANS incrément), intégrité du catalogue (200
// questions, 20 par rôle, identifiants uniques), volume de conversations.
// Autres rôles : leur usage personnel (conversations) + leur profil IA.
// Aucun secret n'est renvoyé : seuls des booléens et des compteurs.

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
    const date = new Date().toISOString();

    const serviceResponsable =
      ctx.role === 'RESPONSABLE_SERVICE'
        ? ((await db.utilisateur.findUnique({
            where: { id: ctx.userId },
            select: { serviceResponsable: true },
          }))?.serviceResponsable ?? null)
        : null;
    const profil = profilIaDuContexte(ctx, serviceResponsable);

    // Usage personnel (tous rôles)
    const [mesConversations, mesMessages] = await Promise.all([
      db.assistantConversation.count({ where: { userId: ctx.userId } }),
      db.assistantMessage.count({ where: { conversation: { userId: ctx.userId } } }),
    ]);

    if (ctx.role !== 'ADMINISTRATEUR') {
      return NextResponse.json({
        date,
        profil,
        usage: {
          conversations: mesConversations,
          messages: mesMessages,
          conservationJours: 90,
        },
        canalLLM: {
          // Les non-admins voient uniquement l'état de service (booléen) :
          // la reformulation est optionnelle, tout fonctionne sans elle.
          actif: Boolean(process.env.LLM_BASE_URL && process.env.LLM_API_KEY),
        },
      });
    }

    // ── Supervision complète (ADMINISTRATEUR uniquement) ─────────────────────
    const jour = date.slice(0, 10);
    const quota = await getRateLimitStatus(`llm:quota:global:${jour}`);
    const llmConfigure = Boolean(process.env.LLM_BASE_URL && process.env.LLM_API_KEY);

    const parRole = new Map<string, number>();
    const ids = new Set<string>();
    for (const q of CATALOGUE) {
      parRole.set(q.role, (parRole.get(q.role) ?? 0) + 1);
      ids.add(q.id);
    }
    // Volet F (28/12/2026) : 203 questions — 200 initiales + 3 extensions des
    // catalogues externes (E1 entreprise, E4 assuré, E5 prestataire).
    const TOTAL_ATTENDU = 203;
    const integrite = {
      total: CATALOGUE.length,
      uniques: ids.size,
      parRole: Object.fromEntries(parRole),
      conforme: CATALOGUE.length === TOTAL_ATTENDU && ids.size === TOTAL_ATTENDU && parRole.size === 10,
    };

    const [totalConversations, totalMessages, conversations24h] = await Promise.all([
      db.assistantConversation.count(),
      db.assistantMessage.count(),
      db.assistantConversation.count({ where: { updatedAt: { gte: new Date(Date.now() - 86_400_000) } } }),
    ]);

    return NextResponse.json({
      date,
      profil,
      canalLLM: {
        actif: llmConfigure,
        // Noms techniques non sensibles (fournisseur/modèle), JAMAIS de clé
        fournisseur: process.env.LLM_PROVIDER || 'openai',
        modele: process.env.LLM_MODEL || '(défaut)',
        encadrement: { timeoutMs: 30_000, quotaJournalier: true, debitMinute: true, contenuJournalise: false },
        quotaDuJour: { utilise: quota.count, backend: quota.backend },
      },
      catalogue: integrite,
      usage: {
        conversations: totalConversations,
        messages: totalMessages,
        conversationsActives24h: conversations24h,
        conservationJours: 90,
      },
      mesConversations,
    });
  } catch (error) {
    if (error instanceof AssistantError) {
      return NextResponse.json({ erreur: error.message }, { status: error.status });
    }
    console.error('[SUPERVISION] Erreur GET :', error);
    return NextResponse.json({ erreur: 'Erreur serveur lors du chargement de la supervision.' }, { status: 500 });
  }
}
