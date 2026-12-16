// ─── Suivi des anomalies — liste filtrable + compteurs du tableau de bord ────
// Audit 16/12/2026 §10-§11 : chaque service ne voit que les anomalies de son
// périmètre (ADMINISTRATEUR et DIRECTION_GENERALE : tout) ; les compteurs du
// tableau de bord sont calculés sur les lignes RÉELLEMENT en base, sans
// doublon (contrainte unique dossier+type).
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { checkAuth } from "@/lib/authorize";
import { getUserInfoFromRequest } from "@/lib/audit-log";

const RANG_PRIORITE: Record<string, number> = { HAUTE: 0, MOYENNE: 1, BASSE: 2 };

/** Services visibles selon le rôle (les rôles externes sont déjà bloqués par
 * le pare-feu Edge — API_PERMISSIONS). */
function servicesVisibles(role: string): string[] | null {
  switch (role) {
    case 'ADMINISTRATEUR':
    case 'DIRECTION_GENERALE':
      return null; // tout
    case 'ACCUEIL':
      return ['ACCUEIL'];
    case 'COMPTABILITE':
      return ['COMPTABILITE'];
    case 'TECHNIQUE':
    case 'RESPONSABLE_SERVICE':
      return ['TECHNIQUE'];
    default:
      return [];
  }
}

export async function GET(request: NextRequest) {
  try {
    const authError = await checkAuth(request);
    if (authError) return authError;
    const userInfo = await getUserInfoFromRequest(request);
    const role = userInfo.role ?? '';
    const services = servicesVisibles(role);
    if (services && services.length === 0) {
      return NextResponse.json({ erreur: "Aucune anomalie n'est rattachée à votre rôle." }, { status: 403 });
    }

    const { searchParams } = new URL(request.url);
    const etat = searchParams.get('etat') || undefined;
    const type = searchParams.get('type') || undefined;
    const priorite = searchParams.get('priorite') || undefined;

    const where = {
      ...(services ? { serviceResponsable: { in: services } } : {}),
      ...(etat ? { etat } : {}),
      ...(type ? { type } : {}),
      ...(priorite ? { priorite } : {}),
    };

    const anomalies = await db.anomalie.findMany({
      where,
      orderBy: [{ priorite: 'asc' }, { detecteLe: 'desc' }],
      include: {
        dossier: {
          select: {
            id: true,
            numeroDossier: true,
            statut: true,
            beneficiaire: true,
            nSS: true,
            categorieDossier: true,
            source: true,
            nombrePiecesDeclare: true,
            numeroDemande: true,
            montantReclame: true,
            montantValide: true,
            montantPaye: true,
            montantISA: true,
            montantCompta: true,
            dateRapprochement: true,
            referenceISA: true,
            referenceCompta: true,
            createdAt: true,
            societe: { select: { nom: true } },
            assure: { select: { nom: true, prenom: true, nSS: true } },
            createur: { select: { nom: true, role: true } },
            gestionnaireAccueil: { select: { nom: true } },
            gestionnaireTechnique: { select: { nom: true } },
            gestionnaireCompta: { select: { nom: true } },
            _count: { select: { justificatifs: true } },
          },
        },
      },
    });

    // Tri stable : HAUTE d'abord (orderBy alphabétique sur priorite ne
    // reflète pas l'ordre métier — on trie côté serveur après lecture).
    anomalies.sort((a, b) =>
      (RANG_PRIORITE[a.priorite] ?? 9) - (RANG_PRIORITE[b.priorite] ?? 9)
      || a.dossier.numeroDossier.localeCompare(b.dossier.numeroDossier));

    // Compteurs du tableau de bord — sur les anomalies du périmètre du rôle,
    // indépendamment des filtres (§11 : calculés sur les lignes réelles).
    const [parEtat, parService, parType] = await Promise.all([
      db.anomalie.groupBy({ by: ['etat'], _count: true, ...(services ? { where: { serviceResponsable: { in: services } } } : {}) }),
      db.anomalie.groupBy({ by: ['serviceResponsable'], _count: true }),
      db.anomalie.groupBy({ by: ['type'], _count: true }),
    ]);

    return NextResponse.json({
      anomalies,
      compteurs: {
        total: anomalies.length,
        parEtat: Object.fromEntries(parEtat.map((g) => [g.etat, g._count])),
        parService: Object.fromEntries(parService.map((g) => [g.serviceResponsable, g._count])),
        parType: Object.fromEntries(parType.map((g) => [g.type, g._count])),
      },
    });
  } catch (error) {
    console.error('[ANOMALIES] Erreur:', error);
    return NextResponse.json({ erreur: "Erreur lors de l'opération." }, { status: 500 });
  }
}
