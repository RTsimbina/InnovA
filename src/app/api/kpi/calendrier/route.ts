/**
 * /api/kpi/calendrier — Calendrier de travail du module KPI (jours ouvrés).
 * ADMINISTRATEUR uniquement (paramétrage du module — matrice API_PERMISSIONS).
 *
 * GET    : configuration (jours travaillés de la semaine, minutes ouvrées par
 *          jour) + jours fériés (actifs et historiques).
 * PUT    : modification de la configuration — journalisée (HistoriqueParametre).
 * POST   : ajout/mise à jour d'un jour férié (date + libellé) — journalisé.
 * DELETE : désactivation d'un jour férié (actif = false — la ligne reste
 *          conservée, aucune suppression d'historique) — journalisé.
 *
 * Le calendrier est CONSOMMÉ PAR LE MOTEUR (chargerCalendrier) : chaque
 * changement s'applique aux prochains calculs — les performances déjà calculées
 * et les versions d'objectifs passées ne sont jamais rétroactivement réécrites.
 */

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/lib/db';
import { checkAuth } from '@/lib/authorize';
import { logParametreChange, getUserInfoFromRequest } from '@/lib/audit-log';
import { parseJsonBody } from '@/lib/validation/parse';

const regexDateIso = /^\d{4}-\d{2}-\d{2}$/;

const schemaConfig = z.object({
  /** Jours travaillés de la semaine (ISO : 1 = lundi … 7 = dimanche), au moins un. */
  joursTravailles: z.array(z.number().int().min(1).max(7)).min(1).max(7),
  /** Minutes ouvrées d'une journée complète (60 … 1440 — 480 = 8 h). */
  minutesParJourOuvre: z.number().int().min(60).max(1440),
});

const schemaFerie = z.object({
  date: z.string().regex(regexDateIso, 'Date attendue au format AAAA-MM-JJ.'),
  libelle: z.string().trim().min(2).max(120),
});

const schemaFerieSuppression = z.object({
  date: z.string().regex(regexDateIso, 'Date attendue au format AAAA-MM-JJ.'),
});

export async function GET(request: NextRequest) {
  const authError = await checkAuth(request);
  if (authError) return authError;
  const [config, feries] = await Promise.all([
    db.calendrierKpi.findUnique({ where: { id: 'calendrier-kpi' } }),
    db.jourFerie.findMany({ orderBy: { date: 'asc' } }),
  ]);
  return NextResponse.json({
    // Repli explicite : le moteur utilise ces mêmes valeurs par défaut si la
    // ligne singleton n'existe pas encore (migration non appliquée).
    config: config ?? { id: 'calendrier-kpi', joursTravailles: '1,2,3,4,5', minutesParJourOuvre: 480 },
    joursFeries: feries,
  });
}

/** PUT — configuration du calendrier (jours travaillés + minutes/jour ouvré). */
export async function PUT(request: NextRequest) {
  const authError = await checkAuth(request);
  if (authError) return authError;
  const parsed = await parseJsonBody(request, schemaConfig);
  if (!parsed.success) return parsed.response;
  const { joursTravailles, minutesParJourOuvre } = parsed.data;

  try {
    const { nom, id } = await getUserInfoFromRequest(request);
    const jours = [...new Set(joursTravailles)].sort((a, b) => a - b);
    const avant = await db.calendrierKpi.findUnique({ where: { id: 'calendrier-kpi' } });
    const config = await db.calendrierKpi.upsert({
      where: { id: 'calendrier-kpi' },
      create: { id: 'calendrier-kpi', joursTravailles: jours.join(','), minutesParJourOuvre, modifieParId: id ?? null },
      update: { joursTravailles: jours.join(','), minutesParJourOuvre, modifieParId: id ?? null },
    });
    await logParametreChange({
      entite: 'CalendrierKpi', entiteId: config.id, champ: 'joursTravailles;minutesParJourOuvre',
      ancienneValeur: avant ? { joursTravailles: avant.joursTravailles, minutesParJourOuvre: avant.minutesParJourOuvre } : null,
      nouvelleValeur: { joursTravailles: jours.join(','), minutesParJourOuvre },
      modifiePar: nom, modifieParId: id ?? undefined,
      action: avant ? 'MODIFICATION' : 'CREATION',
      module: 'KPI',
      objet: 'Calendrier de travail (jours ouvrés)',
      motif: `Jours travaillés : ${jours.join(', ')} ; ${minutesParJourOuvre} minutes ouvrées par jour.`,
      request,
    });
    return NextResponse.json(config, { status: 201 });
  } catch (e) {
    console.error('Erreur modification calendrier KPI :', e);
    return NextResponse.json({ erreur: 'Erreur lors de la modification du calendrier.' }, { status: 500 });
  }
}

/** POST — ajout/mise à jour d'un jour férié (actif = true). */
export async function POST(request: NextRequest) {
  const authError = await checkAuth(request);
  if (authError) return authError;
  const parsed = await parseJsonBody(request, schemaFerie);
  if (!parsed.success) return parsed.response;
  const { date, libelle } = parsed.data;

  try {
    const { nom, id } = await getUserInfoFromRequest(request);
    const dateFerie = new Date(`${date}T00:00:00Z`);
    const existant = await db.jourFerie.findUnique({ where: { date: dateFerie } });
    const ferie = await db.jourFerie.upsert({
      where: { date: dateFerie },
      create: { date: dateFerie, libelle, actif: true, creeParId: id ?? null },
      update: { libelle, actif: true },
    });
    await logParametreChange({
      entite: 'JourFerie', entiteId: ferie.id, champ: 'date;libelle;actif',
      ancienneValeur: existant ? { date, libelle: existant.libelle, actif: existant.actif } : null,
      nouvelleValeur: { date, libelle, actif: true },
      modifiePar: nom, modifieParId: id ?? undefined,
      action: existant ? 'MODIFICATION' : 'CREATION',
      module: 'KPI',
      objet: `Jour férié du ${date} — ${libelle}`,
      motif: existant
        ? (existant.actif ? 'Mise à jour du libellé du jour férié.' : 'Réactivation du jour férié.')
        : 'Ajout d\u2019un jour férié au calendrier de travail.',
      request,
    });
    return NextResponse.json(ferie, { status: 201 });
  } catch (e) {
    console.error('Erreur ajout jour férié KPI :', e);
    return NextResponse.json({ erreur: 'Erreur lors de l\u2019ajout du jour férié.' }, { status: 500 });
  }
}

/** DELETE — désactivation d'un jour férié (actif = false, ligne conservée). */
export async function DELETE(request: NextRequest) {
  const authError = await checkAuth(request);
  if (authError) return authError;
  const parsed = await parseJsonBody(request, schemaFerieSuppression);
  if (!parsed.success) return parsed.response;
  const { date } = parsed.data;

  try {
    const { nom, id } = await getUserInfoFromRequest(request);
    const dateFerie = new Date(`${date}T00:00:00Z`);
    const existant = await db.jourFerie.findUnique({ where: { date: dateFerie } });
    if (!existant) {
      return NextResponse.json({ erreur: 'Jour férié introuvable pour cette date.' }, { status: 404 });
    }
    if (!existant.actif) {
      return NextResponse.json({ erreur: 'Ce jour férié est déjà désactivé.' }, { status: 400 });
    }
    const ferie = await db.jourFerie.update({
      where: { date: dateFerie },
      data: { actif: false },
    });
    await logParametreChange({
      entite: 'JourFerie', entiteId: ferie.id, champ: 'actif',
      ancienneValeur: true, nouvelleValeur: false,
      modifiePar: nom, modifieParId: id ?? undefined,
      action: 'MODIFICATION',
      module: 'KPI',
      objet: `Jour férié du ${date} — ${existant.libelle}`,
      motif: 'Désactivation du jour férié (la ligne reste conservée — aucun historique supprimé).',
      request,
    });
    return NextResponse.json(ferie);
  } catch (e) {
    console.error('Erreur désactivation jour férié KPI :', e);
    return NextResponse.json({ erreur: 'Erreur lors de la désactivation du jour férié.' }, { status: 500 });
  }
}
