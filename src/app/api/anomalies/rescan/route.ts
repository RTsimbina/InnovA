// ─── Rescan des anomalies (ADMINISTRATEUR uniquement) ────────────────────────
// Audit 16/12/2026 : exécute la détection SQL partagée et insère les anomalies
// manquantes avec ON CONFLICT DO NOTHING :
//   • aucun doublon (contrainte unique dossierId+type) ;
//   • aucune ligne déjà prise en charge n'est réinitialisée ;
//   • rien n'est « corrigé » automatiquement — la détection crée des
//     signalements, la correction reste un acte humain tracé.
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { checkAuth } from "@/lib/authorize";
import { getUserInfoFromRequest } from "@/lib/audit-log";
import { SQL_DETECTION_ANOMALIES } from "@/lib/anomalies-detect-sql";

export async function POST(request: NextRequest) {
  try {
    const authError = await checkAuth(request);
    if (authError) return authError;
    const userInfo = await getUserInfoFromRequest(request);
    if (userInfo.role !== 'ADMINISTRATEUR') {
      return NextResponse.json({ erreur: 'Seul l\u2019ADMINISTRATEUR peut relancer la détection des anomalies.' }, { status: 403 });
    }

    const detectees = await db.$queryRawUnsafe<
      { dossierId: string; type: string; serviceResponsable: string; priorite: string; detail: string }[]
    >(SQL_DETECTION_ANOMALIES);

    const ids = new Map<string, { id: string; numeroDossier: string }>();
    const dossiers = await db.dossier.findMany({ select: { id: true, numeroDossier: true } });
    for (const d of dossiers) ids.set(d.id, d);

    let creees = 0;
    await db.$transaction(async (tx) => {
      for (const a of detectees) {
        const res = await tx.anomalie.createMany({
          data: [{
            dossierId: a.dossierId,
            type: a.type,
            serviceResponsable: a.serviceResponsable,
            priorite: a.priorite,
            detail: a.detail,
            etat: 'A_TRAITER',
          }],
          skipDuplicates: true, // ON CONFLICT DO NOTHING — idempotent
        });
        creees += res.count;
        if (res.count > 0) {
          // Journal de régularisation : un événement DETECTION par anomalie créée
          const [ligne] = await tx.$queryRaw<{ id: string }[]>`
            SELECT "id" FROM "Anomalie" WHERE "dossierId" = ${a.dossierId} AND "type" = ${a.type}`;
          if (ligne) {
            await tx.anomalieEvenement.create({
              data: {
                anomalieId: ligne.id,
                action: 'DETECTION',
                nouvelEtat: 'A_TRAITER',
                detail: `Anomalie détectée par la détection automatique (audit 16/12/2026) — dossier ${ids.get(a.dossierId)?.numeroDossier ?? a.dossierId}`,
                utilisateurId: userInfo.id,
                utilisateurNom: userInfo.nom,
                roleUtilisateur: userInfo.role,
              },
            });
          }
        }
      }
    });

    const [total, parEtat] = await Promise.all([
      db.anomalie.count(),
      db.anomalie.groupBy({ by: ['etat'], _count: true }),
    ]);

    return NextResponse.json({
      detectees: detectees.length,
      creees,
      dejaPresentes: detectees.length - creees,
      totalEnBase: total,
      parEtat: Object.fromEntries(parEtat.map((g) => [g.etat, g._count])),
    });
  } catch (error) {
    console.error('[ANOMALIES_RESCAN] Erreur:', error);
    return NextResponse.json({ erreur: 'Erreur lors du rescan des anomalies.' }, { status: 500 });
  }
}
