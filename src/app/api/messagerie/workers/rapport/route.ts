/**
 * POST /api/messagerie/workers/rapport — Worker « Rapport de messagerie ».
 * ────────────────────────────────────────────────────────────────────────────
 * Planification : chaque soir 18:00 heure d'Antananarivo (cron 0 15 * * * UTC,
 * messagerie-rapport.yml). Auth : Bearer CRON_SECRET (fail-closed).
 *
 * Actions : statistiques du jour (débute à 00:00 Indian/Antananarivo) —
 * volumes par statut, par catégorie, par serveur — archivées dans
 * RapportMessagerie « RAPPORT_SOIR » ; e-mail aux destinataires
 * d'administration configurés.
 */
import { NextRequest, NextResponse } from 'next/server';
import { estAppelMachineAutorise } from '@/lib/mail/api-auth';
import { executerRapportSoir } from '@/lib/messagerie/workers';

export const maxDuration = 60;
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  if (!(await estAppelMachineAutorise(request))) {
    return NextResponse.json({ erreur: 'Non autorisé' }, { status: 401 });
  }

  try {
    const resultat = await executerRapportSoir();
    return NextResponse.json({ ok: true, ...resultat });
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : String(e);
    console.error('[worker/rapport] échec :', message);
    return NextResponse.json({ ok: false, erreur: message.slice(0, 500) }, { status: 500 });
  }
}
