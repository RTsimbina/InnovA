/**
 * POST /api/messagerie/workers/bloques — Worker « Contrôle des messages bloqués ».
 * ────────────────────────────────────────────────────────────────────────────
 * Planification : toutes les 15 minutes (messagerie-bloques.yml).
 * Auth : Bearer CRON_SECRET (fail-closed).
 *
 * Actions : récupération des orphelins (verrous EN_COURS expirés), comptage
 * des anomalies (incertains, échecs 24 h, attente ancienne, bloqués, serveur
 * indisponible), alerte administrateurs (notification + e-mail throttlé 6 h).
 */
import { NextRequest, NextResponse } from 'next/server';
import { estAppelMachineAutorise } from '@/lib/mail/api-auth';
import { executerControleBloques } from '@/lib/messagerie/workers';

export const maxDuration = 60;
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  if (!(await estAppelMachineAutorise(request))) {
    return NextResponse.json({ erreur: 'Non autorisé' }, { status: 401 });
  }

  try {
    const resultat = await executerControleBloques();
    return NextResponse.json({ ok: true, ...resultat });
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : String(e);
    console.error('[worker/bloques] échec :', message);
    return NextResponse.json({ ok: false, erreur: message.slice(0, 500) }, { status: 500 });
  }
}
