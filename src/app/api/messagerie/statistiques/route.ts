/**
 * GET /api/messagerie/statistiques — Tableau de bord du service de messagerie.
 * ────────────────────────────────────────────────────────────────────────────
 * Consolidé pour la vue Messagerie : état de la file (tous statuts, y compris
 * INCERTAIN/BLOQUE), volumes 24 h, santé des infrastructures SMTP, dernière
 * exécution connue des workers (dernier RapportMessagerie) et configuration
 * courante (mode de livraison).
 */

import { NextRequest, NextResponse } from 'next/server';
import { checkAuth } from '@/lib/authorize';
import { db } from '@/lib/db';
import { obtenirConfiguration } from '@/lib/messagerie/configuration';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const authError = await checkAuth(request);
  if (authError) return authError;

  const depuis24h = new Date(Date.now() - 24 * 60 * 60 * 1000);

  const [parStatutRaw, envoyes24h, echecs24h, serveurs, config, dernierRapport] = await Promise.all([
    db.courrielSortant.groupBy({ by: ['statut'], _count: { statut: true } }),
    db.courrielSortant.count({ where: { statut: 'ENVOYE', envoyeLe: { gte: depuis24h } } }),
    db.courrielSortant.count({ where: { statut: 'ECHEC', updatedAt: { gte: depuis24h } } }),
    db.serveurSmtp.findMany({
      select: {
        id: true, nom: true, type: true, hote: true, port: true, actif: true,
        statutSante: true, derniereVerification: true, latenceMs: true,
        verificationsEchouees: true, derniereErreurVerif: true,
      },
    }),
    obtenirConfiguration(),
    db.rapportMessagerie.findFirst({ orderBy: { createdAt: 'desc' }, select: { id: true, type: true, createdAt: true, totalEnvoyes: true, totalEchecs: true } }),
  ]);

  const total = (s: string) => parStatutRaw.find((g) => g.statut === s)?._count.statut ?? 0;

  return NextResponse.json({
    file: {
      enAttente: total('EN_ATTENTE'),
      enCours: total('EN_COURS'),
      envoye: total('ENVOYE'),
      echec: total('ECHEC'),
      incertain: total('INCERTAIN'),
      bloque: total('BLOQUE'),
      parStatut: parStatutRaw.map((g) => ({ statut: g.statut, total: g._count.statut })),
    },
    volumes24h: { envoyes: envoyes24h, echecs: echecs24h },
    serveurs,
    configuration: {
      modeLivraison: config.modeLivraison,
      serveurPrincipalId: config.serveurPrincipalId,
      serveurSecoursId: config.serveurSecoursId,
      basculeAutoSecours: config.basculeAutoSecours,
      actif: config.actif,
      relanceApresHeures: config.relanceApresHeures,
      destinatairesAdministration: config.destinatairesAdministration,
    },
    dernierRapport,
  });
}
