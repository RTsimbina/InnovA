/**
 * /api/kpi/objectifs — Délais cibles par service/type de dossier.
 * GET  : versions en vigueur + historique des anciennes valeurs (ADMINISTRATEUR).
 * POST : modification VERSIONNÉE — la version en vigueur est fermée
 *        (valideAu = maintenant) et une nouvelle ligne est créée ; le motif est
 *        obligatoire et le changement est journalisé (HistoriqueParametre,
 *        audit immuable). Les KPI d'époque restent recalculables.
 *
 * UNITÉ (bascule « jours ouvrés » 28/12/2026) : la saisie se fait en JOURS
 * OUVRES (delaiJoursOuvres — jours travaillés du calendrier de l'entreprise,
 * week-ends et jours fériés non travaillés exclus). La saisie en minutes
 * calendaires (delaiMinutes) reste acceptée uniquement pour créer une version
 * ère HISTORIQUE — exactement une des deux unités est renseignée (CHECK en
 * base) ; les anciennes versions ne sont JAMAIS converties : l'historique
 * conserve chaque valeur dans son unité d'origine.
 */

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/lib/db';
import { checkAuth } from '@/lib/authorize';
import { logParametreChange, getUserInfoFromRequest } from '@/lib/audit-log';
import { parseJsonBody } from '@/lib/validation/parse';
import { SERVICES_KPI } from '@/lib/kpi-etapes';

const schemaCreation = z
  .object({
    service: z.enum(SERVICES_KPI),
    typeDossier: z.string().trim().max(80).optional().nullable(),
    /** Ère actuelle : délai cible en JOURS OUVRES (0,5 … 365 ; ≤ 2 décimales). */
    delaiJoursOuvres: z
      .number()
      .min(0.5)
      .max(365)
      .refine((v) => Math.round(v * 100) === v * 100, { message: 'Au plus 2 décimales.' })
      .optional(),
    /** Ère historique (déprécié) : minutes calendaires — conservé pour compatibilité. */
    delaiMinutes: z.number().int().min(1).max(60 * 24 * 30).optional(),
    motif: z.string().trim().min(10).max(500),
  })
  .refine(
    (d) => (d.delaiJoursOuvres !== undefined) !== (d.delaiMinutes !== undefined),
    { message: 'Renseigner exactement une unité : delaiJoursOuvres (jours ouvrés) ou delaiMinutes (historique).' },
  );

export async function GET(request: NextRequest) {
  const authError = await checkAuth(request);
  if (authError) return authError;
  const [enVigueur, historique] = await Promise.all([
    db.objectifDelai.findMany({ where: { valideAu: null }, orderBy: [{ service: 'asc' }, { typeDossier: 'asc' }] }),
    db.objectifDelai.findMany({ where: { valideAu: { not: null } }, orderBy: { valideDu: 'desc' }, take: 200 }),
  ]);
  return NextResponse.json({ enVigueur, historique });
}

export async function POST(request: NextRequest) {
  const authError = await checkAuth(request);
  if (authError) return authError;
  const parsed = await parseJsonBody(request, schemaCreation);
  if (!parsed.success) return parsed.response;
  const { service, typeDossier, delaiJoursOuvres, delaiMinutes, motif } = parsed.data;
  const enJoursOuvres = delaiJoursOuvres !== undefined;
  const champUnite = enJoursOuvres ? 'delaiJoursOuvres' : 'delaiMinutes';
  const valeurUnite = enJoursOuvres ? delaiJoursOuvres : delaiMinutes;

  try {
    const { nom, id } = await getUserInfoFromRequest(request);
    const resultat = await db.$transaction(async (tx) => {
      const precedentes = await tx.objectifDelai.findMany({
        where: { service, typeDossier: typeDossier ?? null, valideAu: null },
      });
      const now = new Date();
      for (const p of precedentes) {
        await tx.objectifDelai.update({ where: { id: p.id }, data: { valideAu: now } });
      }
      const cree = await tx.objectifDelai.create({
        data: {
          service,
          typeDossier: typeDossier ?? null,
          ...(enJoursOuvres
            ? { delaiJoursOuvres, delaiMinutes: null }
            : { delaiMinutes, delaiJoursOuvres: null }),
          valideDu: now,
          motif,
          creeParId: id ?? '',
        },
      });
      // Audit immuable : ancienne → nouvelle valeur (unité tracée)
      await logParametreChange({
        entite: 'ObjectifDelai', entiteId: cree.id, champ: champUnite,
        ancienneValeur: enJoursOuvres
          ? precedentes[0]?.delaiJoursOuvres ?? null
          : precedentes[0]?.delaiMinutes ?? null,
        nouvelleValeur: valeurUnite ?? 0,
        modifiePar: nom, modifieParId: id ?? undefined,
        action: precedentes.length > 0 ? 'MODIFICATION' : 'CREATION',
        module: 'KPI',
        objet: `Délai cible ${service}${typeDossier ? ` / ${typeDossier}` : ''} (${enJoursOuvres ? 'jours ouvrés' : 'minutes — historique'})`,
        motif, request,
      });
      return cree;
    });
    return NextResponse.json(resultat, { status: 201 });
  } catch (e) {
    console.error('Erreur création objectif KPI :', e);
    return NextResponse.json({ erreur: 'Erreur lors de la modification de l\u2019objectif.' }, { status: 500 });
  }
}
