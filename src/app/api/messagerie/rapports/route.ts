/**
 * GET /api/messagerie/rapports — Rapports quotidiens et alertes des workers.
 * ────────────────────────────────────────────────────────────────────────────
 * Liste paginée des lignes RapportMessagerie (ALERTE_MATIN / RAPPORT_SOIR)
 * produites par les traitements automatiques GitHub Actions — sert aussi de
 * preuve d'exécution (vue Automatisation de la Messagerie).
 */

import { NextRequest, NextResponse } from 'next/server';
import { checkAuth } from '@/lib/authorize';
import { db } from '@/lib/db';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const authError = await checkAuth(request);
  if (authError) return authError;

  const { searchParams } = new URL(request.url);
  const type = searchParams.get('type');
  const page = Math.max(1, parseInt(searchParams.get('page') || '1', 10));
  const pageSize = Math.min(50, Math.max(5, parseInt(searchParams.get('pageSize') || '10', 10)));

  const where = type ? { type } : {};

  const [total, rapports] = await Promise.all([
    db.rapportMessagerie.count({ where }),
    db.rapportMessagerie.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
  ]);

  return NextResponse.json({ total, page, pageSize, rapports });
}
