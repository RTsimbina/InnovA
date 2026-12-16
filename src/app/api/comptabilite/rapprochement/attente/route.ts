import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { checkAuth } from "@/lib/authorize";
import { parserHistorique } from "@/lib/historique-dossier";

/**
 * Arbitrage direction 16/12/2026 (option B — dérogation encadrée) : liste
 * d'attente de rapprochement. Un dossier passé EN_PAIEMENT (ou déjà PAYÉ)
 * SANS rapprochement CONFIRMÉ est un dossier dérogé : il reste en attente de
 * rattrapage tant qu'aucun rapprochement CONFIRMÉ ne couvre ses montants.
 *
 * GET /api/comptabilite/rapprochement/attente
 *   - dossiers EN_PAIEMENT / PAYE sans AUCUNE ligne de rapprochement CONFIRMÉ
 *   - pour chaque dossier : la dérogation tracée (date + justification
 *     complète extraite de l'historique append-only du dossier)
 *
 * La direction surveille cette liste : chaque ligne qui s'y maintient est un
 * paiement engagé sur des montants non encore réconciliés ISA × Comptabilité.
 * Rôles : COMPTABILITE (traitement du rattrapage), ADMINISTRATEUR et
 * DIRECTION_GENERALE (surveillance). Lecture seule — aucun effet de bord.
 */

const ROLES_ATTENTE = ['ADMINISTRATEUR', 'COMPTABILITE', 'DIRECTION_GENERALE'];

export async function GET(request: NextRequest) {
  try {
    const authError = await checkAuth(request);
    if (authError) return authError;

    const userRole = request.headers.get('x-user-role');
    if (!userRole || !ROLES_ATTENTE.includes(userRole)) {
      return NextResponse.json(
        { erreur: "Seuls les rôles 'COMPTABILITE', 'ADMINISTRATEUR' et 'DIRECTION_GENERALE' peuvent consulter la liste d'attente de rapprochement." },
        { status: 403 }
      );
    }

    const dossiers = await db.dossier.findMany({
      where: {
        statut: { in: ['EN_PAIEMENT', 'PAYE'] },
        rapprochements: { none: { statutRapprochement: 'CONFIRME' } },
      },
      select: {
        id: true,
        numeroDossier: true,
        statut: true,
        beneficiaire: true,
        montantReclame: true,
        montantEligible: true,
        montantISA: true,
        montantCompta: true,
        historique: true,
        societe: { select: { nom: true } },
        prestataire: { select: { nom: true } },
      },
      orderBy: { updatedAt: 'asc' },
    });

    const attente = dossiers.map((d) => {
      // La dérogation est l'entrée EN_PAIEMENT de l'historique portant la
      // mention « DÉROGATION » (écrite par la garde serveur du PATCH) ;
      // un dossier EN_PAIEMENT sans rapprochement confirmé ET sans entrée
      // dérogation connue reste dans la liste (rattrapage) — justification
      // null (cas vénérable antérieur à l'arbitrage).
      const entrees = parserHistorique(d.historique);
      const derogation = entrees
        .filter((e): e is { statut?: unknown; commentaire?: unknown; date?: unknown } =>
          typeof e === 'object' && e !== null)
        .filter((e) => e.statut === 'EN_PAIEMENT'
          && typeof e.commentaire === 'string'
          && e.commentaire.includes('DÉROGATION'))
        .pop();

      return {
        dossierId: d.id,
        numeroDossier: d.numeroDossier,
        statut: d.statut,
        beneficiaire: d.beneficiaire,
        societe: d.societe?.nom ?? null,
        prestataire: d.prestataire?.nom ?? null,
        montantReclame: d.montantReclame,
        montantEligible: d.montantEligible,
        montantISA: d.montantISA,
        montantCompta: d.montantCompta,
        dateDerogation: typeof derogation?.date === 'string' ? derogation.date : null,
        justificationDerogation:
          typeof derogation?.commentaire === 'string' ? derogation.commentaire : null,
      };
    });

    return NextResponse.json({ attente, total: attente.length });
  } catch (error) {
    console.error('Erreur liste d\u2019attente de rapprochement :', error);
    return NextResponse.json(
      { erreur: 'Erreur lors du calcul de la liste d\u2019attente de rapprochement' },
      { status: 500 }
    );
  }
}
