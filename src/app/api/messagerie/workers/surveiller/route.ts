/**
 * POST /api/messagerie/workers/surveiller — Worker « Surveillance SMTP ».
 * ────────────────────────────────────────────────────────────────────────────
 * Planification : toutes les 30 minutes (messagerie-surveillance.yml).
 * Auth : Bearer CRON_SECRET (fail-closed).
 *
 * Actions : handshake SMTP (aucun e-mail envoyé) sur chaque infrastructure
 * active ; mise à jour de la santé (OK / INDISPONIBLE, latence, série
 * d'échecs) ; alerte administrateurs sur dégradation (première occurrence)
 * et notification de rétablissement.
 */
import { NextRequest, NextResponse } from 'next/server';
import { estAppelMachineAutorise } from '@/lib/mail/api-auth';
import { executerSurveillance } from '@/lib/messagerie/workers';

export const maxDuration = 120;
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  if (!(await estAppelMachineAutorise(request))) {
    return NextResponse.json({ erreur: 'Non autorisé' }, { status: 401 });
  }

  try {
    const resultat = await executerSurveillance();
    return NextResponse.json({ ok: true, ...resultat });
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : String(e);
    console.error('[worker/surveiller] échec :', message);
    return NextResponse.json({ ok: false, erreur: message.slice(0, 500) }, { status: 500 });
  }
}
