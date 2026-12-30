/**
 * POST /api/messagerie/workers/traiter — Worker « Traitement des e-mails ».
 * ────────────────────────────────────────────────────────────────────────────
 * Planification : toutes les 5 minutes (GitHub Actions messagerie-traitement.yml).
 * Auth : Bearer CRON_SECRET (fail-closed — passe dédiée du middleware Edge).
 * Aucune session navigateur n'est admise : traitement automatique uniquement.
 *
 * Actions : récupération des orphelins (verrous expirés) puis réservation
 * atomique (FOR UPDATE SKIP LOCKED) et livraison via la chaîne administrée
 * (Postfix / Entreprise / principal + secours — bascule contrôlée,
 * anti-doublon pour les remises ambiguës).
 */
import { NextRequest, NextResponse } from 'next/server';
import { estAppelMachineAutorise } from '@/lib/mail/api-auth';
import { executerTraitement } from '@/lib/messagerie/workers';

export const maxDuration = 60;
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  if (!(await estAppelMachineAutorise(request))) {
    return NextResponse.json({ erreur: 'Non autorisé' }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const limite = Math.min(50, Math.max(1, parseInt(searchParams.get('limite') || '25', 10)));

  try {
    const resultat = await executerTraitement(limite);
    return NextResponse.json({ ok: true, ...resultat, erreurs: resultat.erreurs.slice(0, 10) });
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : String(e);
    console.error('[worker/traiter] échec :', message);
    return NextResponse.json({ ok: false, erreur: message.slice(0, 500) }, { status: 500 });
  }
}
