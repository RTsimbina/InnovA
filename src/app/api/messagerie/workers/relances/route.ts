/**
 * POST /api/messagerie/workers/relances — Worker « Relances ».
 * ────────────────────────────────────────────────────────────────────────────
 * Planification : toutes les heures (messagerie-relances.yml).
 * Auth : Bearer CRON_SECRET (fail-closed).
 *
 * Actions : relance UNIQUE (relanceeLe) des notifications internes non lues
 * au-delà du délai configuré (défaut 24 h, max 20/run) ; rappel
 * administrateurs (throttlé 24 h) pour les livraisons incertaines anciennes.
 */
import { NextRequest, NextResponse } from 'next/server';
import { estAppelMachineAutorise } from '@/lib/mail/api-auth';
import { executerRelances } from '@/lib/messagerie/workers';

export const maxDuration = 60;
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  if (!(await estAppelMachineAutorise(request))) {
    return NextResponse.json({ erreur: 'Non autorisé' }, { status: 401 });
  }

  try {
    const resultat = await executerRelances();
    return NextResponse.json({ ok: true, ...resultat });
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : String(e);
    console.error('[worker/relances] échec :', message);
    return NextResponse.json({ ok: false, erreur: message.slice(0, 500) }, { status: 500 });
  }
}
