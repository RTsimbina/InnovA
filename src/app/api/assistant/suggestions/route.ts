import { NextRequest, NextResponse } from 'next/server';
import { lireTokenSession } from '@/lib/jwt-session';
import { db } from '@/lib/db';
import { buildContext } from '@/lib/assistant/context';
import { suggestionsDuContexte } from '@/lib/assistant/suggestions';
import { AssistantError } from '@/lib/assistant/types';
import { verifierSessionUtilisateur } from '@/lib/session-revocation';
import { ROLE_LABELS } from '@/lib/referentiels';

// ─── Suggestions intelligentes de l'Assistant IA (GET) ───────────────────────
//
// Renvoie les suggestions de questions du rôle connecté, calculées à partir
// des DONNÉES RÉELLES de la plateforme dans son périmètre :
//   - faq       : questions fréquentes du rôle (sélection curatée) ;
//   - activites : suggestions d'activité (données réelles > 0) ;
//   - alertes   : alertes et priorités (données réelles > 0, urgence) ;
//   - rapports  : analyse et rapports (sélection curatée).
//
// Sécurité : le rôle et le périmètre proviennent EXCLUSIVEMENT du token
// signé (mêmes gardes que /api/assistant : révocation de session, contexte
// serveur, isolation appliquée par les mesures). Chaque suggestion référence
// une question DU rôle — le moteur re-vérifie les permissions à l'exécution.
// L'endpoint est en lecture seule : aucune donnée métier n'est exposée ici,
// seules des questions cliquables et des libellés de compteur.

export async function GET(request: NextRequest) {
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

    const ctx = buildContext(token);
    const { faq, activites, alertes, rapports } = await suggestionsDuContexte(ctx);

    return NextResponse.json({
      role: ctx.role,
      roleLabel: ROLE_LABELS[ctx.role] ?? ctx.role,
      nom: ctx.nom,
      genereLe: new Date().toISOString(),
      faq,
      activites,
      alertes,
      rapports,
    });
  } catch (error) {
    if (error instanceof AssistantError) {
      return NextResponse.json({ erreur: error.message }, { status: error.status });
    }
    console.error('[ASSISTANT-SUGGESTIONS] Erreur GET :', error);
    return NextResponse.json({ erreur: 'Erreur serveur lors du calcul des suggestions.' }, { status: 500 });
  }
}
