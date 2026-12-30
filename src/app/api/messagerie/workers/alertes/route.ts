/**
 * POST /api/messagerie/workers/alertes — Worker « Alertes quotidiennes ».
 * ────────────────────────────────────────────────────────────────────────────
 * Planification : chaque matin 07:30 heure d'Antananarivo (cron 30 4 * * * UTC,
 * messagerie-alertes.yml). Auth : Bearer CRON_SECRET (fail-closed).
 *
 * Actions : synthèse de l'état courant (statuts de la file, serveurs
 * indisponibles) → ligne RapportMessagerie « ALERTE_MATIN » ; si problèmes
 * détectés, e-mail aux destinataires d'administration configurés.
 */
import { NextRequest, NextResponse } from 'next/server';
import { estAppelMachineAutorise } from '@/lib/mail/api-auth';
import { executerAlertesQuotidiennes } from '@/lib/messagerie/workers';

export const maxDuration = 60;
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  if (!(await estAppelMachineAutorise(request))) {
    return NextResponse.json({ erreur: 'Non autorisé' }, { status: 401 });
  }

  try {
    const resultat = await executerAlertesQuotidiennes();
    return NextResponse.json({ ok: true, ...resultat });
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : String(e);
    console.error('[worker/alertes] échec :', message);
    return NextResponse.json({ ok: false, erreur: message.slice(0, 500) }, { status: 500 });
  }
}
