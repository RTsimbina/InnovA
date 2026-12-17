import { NextRequest, NextResponse } from "next/server";
import { checkAuth } from "@/lib/authorize";
import { perimetreDepuisHeaders, refuserHorsPerimetre } from "@/lib/data-isolation";
import { db } from "@/lib/db";
import { genererRapportMensuel, type ReportData } from "@/lib/generate-report";
import { round2 } from "@/lib/kpi-queries";
import { enNombre } from "@/lib/money";
import { calculerBudgetContrat } from "@/lib/budget-contrats";
import { APPEL_FONDS_STATUTS } from "@/lib/statuts";

const MOIS_NOMS = ["Janvier", "Février", "Mars", "Avril", "Mai", "Juin", "Juillet", "Août", "Septembre", "Octobre", "Novembre", "Décembre"];

const LABEL_APPEL: Record<string, string> = Object.fromEntries(
  APPEL_FONDS_STATUTS.map((s) => [s.valeur, s.label])
);

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const authError = await checkAuth(request);
    if (authError) return authError;

    // ─── Isolation des données : fail-closed hors périmètre (défense en
    // profondeur — la matrice Edge n'admet déjà que des rôles internes,
    // globaux par nature ; PRESTATAIRE et rôles inconnus sont refusés).
    const isolationError = refuserHorsPerimetre(perimetreDepuisHeaders(request.headers));
    if (isolationError) return isolationError;

    const { id } = await params;
    const { searchParams } = new URL(request.url);
    const mois = parseInt(searchParams.get("mois") || String(new Date().getMonth() + 1));
    const annee = parseInt(searchParams.get("annee") || String(new Date().getFullYear()));

    const societe = await db.societe.findUnique({
      where: { id },
      include: { contrats: { include: { appelsDeFonds: { select: { montant: true, statut: true } } } } },
    });
    if (!societe) return NextResponse.json({ erreur: "Société non trouvée" }, { status: 404 });

    // Bornes du mois en fuseau Antananarivo (UTC+3 fixe) — MÊME convention
    // que les agrégats kpi-queries et le module reporting (harmonisation :
    // avant, bornes en heure serveur → dossiers de bordure de mois différents).
    const start = new Date(Date.UTC(annee, mois - 1, 1) - 3 * 60 * 60 * 1000);
    const end = new Date(Date.UTC(annee, mois, 1) - 3 * 60 * 60 * 1000);
    const where = { societeId: id, dateReception: { gte: start, lt: end } };

    // 3 parallel queries instead of 1 unbounded findMany + dead query
    const [sums, statutRows, benefRows, appelsMois] = await Promise.all([
      db.dossier.aggregate({
        _sum: { montantReclame: true, montantPaye: true, montantValide: true },
        _count: true,
        where,
      }),
      db.dossier.groupBy({
        by: ["statut"],
        _count: { statut: true },
        where,
      }),
      // Per-beneficiaire breakdown via raw SQL
      db.$queryRaw<
        { nom: string; nb_dossiers: bigint; montant: number }[]
      >`
        SELECT COALESCE(CONCAT(a.prenom, ' ', a.nom), d."beneficiaire") AS nom,
               COUNT(*)::bigint                                                    AS nb_dossiers,
               ROUND(SUM(COALESCE(d."montantValide", d."montantReclame")), 2)      AS montant
        FROM "Dossier" d
        LEFT JOIN "Assure" a ON d."assureId" = a.id
        WHERE d."societeId" = ${id}
          AND d."dateReception" >= ${start}
          AND d."dateReception" <  ${end}
        GROUP BY COALESCE(CONCAT(a.prenom, ' ', a.nom), d."beneficiaire")
        ORDER BY montant DESC
      `,
      // Appels de fonds du mois de CETTE société (audit reporting 2026-12 :
      // le rapport n'en parlait pas — sections ajoutées avec les mêmes
      // règles que les tableaux).
      db.appelDeFonds.findMany({
        where: { dateAppel: { gte: start, lt: end }, contrat: { societeId: id } },
        include: { contrat: { select: { reference: true } } },
        orderBy: { dateAppel: "asc" },
      }),
    ]);

    const statutMap = Object.fromEntries(statutRows.map((r) => [r.statut, r._count.statut]));
    const totalRejetes = statutMap["REJETE"] || 0;

    const depensesParBeneficiaire = benefRows.map((r) => ({
      nom: r.nom,
      nbDossiers: Number(r.nb_dossiers),
      montant: r.montant,
    }));

    const contratsData = societe.contrats.map((c) => {
      // P2 « source de vérité unique » : MÊME calcul que les tableaux et le
      // plafond (budget-contrats.ts) — appels NON annulés seulement.
      // FIX audit reporting 2026-12 : avant, sommer() comptait aussi les
      // appels ANNULE (budget utilisé et solde faux dans ce PDF).
      const calc = calculerBudgetContrat(c.budgetAnnuel, c.appelsDeFonds);
      return {
        reference: c.reference,
        budgetAnnuel: round2(calc.budget.toNumber()),
        budgetUtilise: round2(calc.utilise.toNumber()),
        solde: round2(calc.solde.toNumber()),
        taux: calc.taux,
        statut: c.statut,
      };
    });

    const reglesMois = appelsMois.filter((a) => a.statut === "REGLE");
    const enAttenteMois = appelsMois.filter((a) => a.statut === "EN_ATTENTE");
    const annulesMois = appelsMois.filter((a) => a.statut === "ANNULE");

    const data: ReportData = {
      periode: `${MOIS_NOMS[mois - 1]} ${annee} — ${societe.nom}`,
      direction: {
        totalRecus: sums._count,
        totalTraites: (statutMap["VALIDE"] || 0) + (statutMap["PAYE"] || 0),
        totalPayes: statutMap["PAYE"] || 0,
        totalRejetes,
        delaiMoyenGlobal: 0,
        montantTotalReclame: Math.round(enNombre(sums._sum.montantReclame) ?? 0),
        montantTotalPaye: Math.round(enNombre(sums._sum.montantPaye) ?? 0),
        tauxRejet: sums._count > 0 ? Math.round((totalRejetes / sums._count) * 100) : 0,
      },
      parSociete: [{
        societeNom: societe.nom,
        nbDossiers: sums._count,
        montantReclame: Math.round(enNombre(sums._sum.montantReclame) ?? 0),
        montantPaye: Math.round(enNombre(sums._sum.montantPaye) ?? 0),
      }],
      volumeMensuel: [],
      appelsDeFonds: {
        total: appelsMois.length,
        nombreRegles: reglesMois.length,
        montantRegles: round2(reglesMois.reduce((s, a) => s + (enNombre(a.montant) ?? 0), 0)),
        nombreEnAttente: enAttenteMois.length,
        montantEnAttente: round2(enAttenteMois.reduce((s, a) => s + (enNombre(a.montant) ?? 0), 0)),
        nombreAnnules: annulesMois.length,
        lignes: appelsMois.map((a) => ({
          societeNom: societe.nom,
          contrat: a.contrat?.reference || "—",
          montant: round2(enNombre(a.montant) ?? 0),
          statut: LABEL_APPEL[a.statut] || a.statut,
          dateAppel: a.dateAppel.toLocaleDateString("fr-FR", { timeZone: "Indian/Antananarivo" }),
        })),
      },
      fondsDisponibles: {
        totalBudget: round2(contratsData.reduce((s, c) => s + c.budgetAnnuel, 0)),
        totalUtilise: round2(contratsData.reduce((s, c) => s + c.budgetUtilise, 0)),
        totalSolde: round2(contratsData.reduce((s, c) => s + c.solde, 0)),
        lignes: contratsData.map((c) => ({
          societeNom: societe.nom,
          reference: c.reference,
          budget: c.budgetAnnuel,
          utilise: c.budgetUtilise,
          solde: c.solde,
          taux: c.taux,
        })),
      },
      dateGeneration: new Date().toLocaleString("fr-FR", { timeZone: "Indian/Antananarivo" }),
    };

    const pdfBuffer = await genererRapportMensuel(data);
    const filename = `rapport-${societe.nom.replace(/\s+/g, "_")}-${annee}-${String(mois).padStart(2, "0")}.pdf`;
    return new NextResponse(new Uint8Array(pdfBuffer), {
      headers: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${filename}"` },
    });
  } catch (error) {
    console.error("[RAPPORT ENTREPRISE] Erreur:", error);
    return NextResponse.json({ erreur: "Erreur" }, { status: 500 });
  }
}
