import { NextRequest, NextResponse } from "next/server";
import { checkAuth } from "@/lib/authorize";
import { genererRapportMensuel, type ReportData } from "@/lib/generate-report";
import { envoyerCourriel } from "@/lib/mail";
import { parseJsonBody } from "@/lib/validation/parse";
import { rapportMensuelSchema } from "@/lib/validation";
import { z } from "zod";
import { db } from "@/lib/db";
import { APPEL_FONDS_STATUTS } from "@/lib/statuts";
import {
  getStatutCounts, getTotalSums, getSocieteBreakdown, getMonthlyVolume,
  getAvgDelaiPaiement, round2,
} from "@/lib/kpi-queries";
import { calculerBudgetContrat } from "@/lib/budget-contrats";
import { enNombre } from "@/lib/money";

const MOIS_NOMS = [
  "Janvier", "Février", "Mars", "Avril", "Mai", "Juin",
  "Juillet", "Août", "Septembre", "Octobre", "Novembre", "Décembre",
];

/**
 * Paramètres du rapport : mois (1-12) et année, filtre entreprise optionnel.
 * Harmonisation des périodes (audit reporting 2026-12) : le GET honore
 * désormais mois/annee/societeId passés par la vue Reporting — avant, ils
 * étaient ignorés et le PDF décrivait toujours le mois courant, divergeant
 * du mois choisi dans l'interface.
 */
const rapportParamsSchema = z.object({
  mois: z.coerce.number().int().min(1).max(12).optional(),
  annee: z.coerce.number().int().min(2000).max(2100).optional(),
  societeId: z.string().min(1).max(64).optional(),
});

/**
 * Bornes du mois en fuseau Antananarivo (UTC+3 fixe) — MÊME convention que
 * les agrégats kpi-queries (zonedBornesAnnee) : les indicateurs du PDF et
 * ceux de l'application couvrent exactement les mêmes instants.
 */
function bornesMois(annee: number, mois: number) {
  const debut = new Date(Date.UTC(annee, mois - 1, 1) - 3 * 60 * 60 * 1000);
  const fin = new Date(Date.UTC(annee, mois, 1) - 3 * 60 * 60 * 1000);
  return { debut, fin };
}

const LABEL_APPEL: Record<string, string> = Object.fromEntries(
  APPEL_FONDS_STATUTS.map((s) => [s.valeur, s.label])
);

async function buildReportData(
  mois: number,
  annee: number,
  societeId?: string
): Promise<ReportData> {
  // Filtrer les donnees par la periode demandee (mois/annee) + entreprise.
  const { debut, fin } = bornesMois(annee, mois);
  const periodeFilter = {
    dateReception: { gte: debut, lt: fin },
    ...(societeId ? { societeId } : {}),
  };
  const plage = { debut, fin };

  const [statuts, sums, parSociete, volumeMensuel, delaiMoyenGlobal, appels, contrats] =
    await Promise.all([
      getStatutCounts(periodeFilter),
      getTotalSums(periodeFilter),
      getSocieteBreakdown(periodeFilter),
      getMonthlyVolume(annee),
      // Harmonisation : le délai moyen est calculé sur la MÊME période que
      // les autres indicateurs (avant : moyenne globale hors période).
      getAvgDelaiPaiement(plage),
      // ─── Appels de fonds du mois (date d'appel ∈ période) ────────────────
      db.appelDeFonds.findMany({
        where: {
          dateAppel: { gte: debut, lt: fin },
          ...(societeId ? { contrat: { societeId } } : {}),
        },
        include: {
          contrat: {
            select: { reference: true, societe: { select: { nom: true } } },
          },
        },
        orderBy: { dateAppel: "asc" },
      }),
      // ─── Fonds disponibles par contrat (règle de calcul UNIQUE —
      // budget-contrats.ts : appels NON annulés, source de vérité partagée
      // avec les tableaux de l'application et le plafond budgétaire) ───────
      db.contrat.findMany({
        where: societeId ? { societeId } : {},
        include: {
          appelsDeFonds: { select: { montant: true, statut: true } },
          societe: { select: { nom: true } },
        },
        orderBy: { reference: "asc" },
      }),
    ]);

  const c = (s: string) => statuts[s] || 0;
  const totalRejetes = c("REJETE");
  const tauxRejet = sums.total > 0 ? round2((totalRejetes / sums.total) * 100) : 0;

  // ─── Appels de fonds du mois : mêmes statuts que les tableaux ─────────────
  const regles = appels.filter((a) => a.statut === "REGLE");
  const enAttente = appels.filter((a) => a.statut === "EN_ATTENTE");
  const annules = appels.filter((a) => a.statut === "ANNULE");
  const appelsDeFonds: ReportData["appelsDeFonds"] = {
    total: appels.length,
    nombreRegles: regles.length,
    montantRegles: round2(regles.reduce((s, a) => s + (enNombre(a.montant) ?? 0), 0)),
    nombreEnAttente: enAttente.length,
    montantEnAttente: round2(enAttente.reduce((s, a) => s + (enNombre(a.montant) ?? 0), 0)),
    nombreAnnules: annules.length,
    lignes: appels.map((a) => ({
      societeNom: a.contrat?.societe?.nom || "Inconnu",
      contrat: a.contrat?.reference || "—",
      montant: round2(enNombre(a.montant) ?? 0),
      statut: LABEL_APPEL[a.statut] || a.statut,
      dateAppel: a.dateAppel.toLocaleDateString("fr-FR", { timeZone: "Indian/Antananarivo" }),
    })),
  };

  // ─── Fonds disponibles : budget annuel − appels non annulés (solde
  // négatif = dépassement, jamais masqué — même règle que les tableaux) ────
  const budgets = contrats.map((ct) => {
    const calc = calculerBudgetContrat(ct.budgetAnnuel, ct.appelsDeFonds);
    return {
      societeNom: ct.societe?.nom || "Inconnu",
      reference: ct.reference,
      budget: round2(calc.budget.toNumber()),
      utilise: round2(calc.utilise.toNumber()),
      solde: round2(calc.solde.toNumber()),
      taux: calc.taux,
    };
  });
  const fondsDisponibles: ReportData["fondsDisponibles"] = {
    totalBudget: round2(budgets.reduce((s, b) => s + b.budget, 0)),
    totalUtilise: round2(budgets.reduce((s, b) => s + b.utilise, 0)),
    totalSolde: round2(budgets.reduce((s, b) => s + b.solde, 0)),
    lignes: budgets,
  };

  return {
    periode: `${MOIS_NOMS[mois - 1]} ${annee}`,
    direction: {
      totalRecus: c("RECU"),
      totalTraites: c("VALIDE") + c("PAYE"),
      totalPayes: c("PAYE"),
      totalRejetes,
      delaiMoyenGlobal,
      montantTotalReclame: sums.montantReclame,
      montantTotalPaye: sums.montantPaye,
      tauxRejet,
    },
    parSociete,
    volumeMensuel,
    appelsDeFonds,
    fondsDisponibles,
    dateGeneration: new Date().toLocaleString("fr-FR", { timeZone: "Indian/Antananarivo" }),
  };
}

async function construirePdf(
  mois: number,
  annee: number,
  societeId?: string
): Promise<Buffer> {
  const data = await buildReportData(mois, annee, societeId);
  return genererRapportMensuel(data);
}

export async function POST(request: NextRequest) {
  try {
    const authError = await checkAuth(request);
    if (authError) return authError;

    // ─── Validation Zod centralisée (mois 1-12, année, emails destinataires) ─
    const parsed = await parseJsonBody(request, rapportMensuelSchema);
    if (!parsed.success) return parsed.response;
    const { mois, annee, destinataires } = parsed.data;

    const pdfBuffer = await construirePdf(mois, annee);

    if (destinataires && destinataires.length > 0) {
      // Emails validés et limités à 20 par le schéma Zod
      const filename = `rapport-innova-${annee}-${String(mois).padStart(2, "0")}.pdf`;
      // Envoi via le service de messagerie centralisé (file d'attente + retry + suivi)
      const resultatEnvoi = await envoyerCourriel({
        destinataires,
        sujet: `InnovA — Rapport Mensuel ${MOIS_NOMS[mois - 1]} ${annee}`,
        texte: `Veuillez trouver ci-joint le rapport mensuel InnovA pour la période ${MOIS_NOMS[mois - 1]} ${annee}.`,
        piecesJointes: [{
          nom: filename,
          contenuBase64: Buffer.from(pdfBuffer).toString("base64"),
          contentType: "application/pdf",
        }],
        categorie: "RAPPORT_PDF",
        priorite: 4,
        source: "reporting/rapport",
        traiter: true,
      });
      if (!resultatEnvoi.accepte) {
        console.error("[REPORT] Envoi refusé par le service de messagerie:", resultatEnvoi.motif);
      } else if (resultatEnvoi.envoi?.livraison && !resultatEnvoi.envoi.livraison.ok) {
        console.warn("[REPORT] Livraison différée (restée en file):", resultatEnvoi.envoi.livraison.erreur);
      }
    }

    const filename = `rapport-innova-${annee}-${String(mois).padStart(2, "0")}.pdf`;
    return new NextResponse(new Uint8Array(pdfBuffer), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${filename}"`,
      },
    });
  } catch (error) {
    console.error("[REPORT] Erreur:", error);
    return NextResponse.json(
      { erreur: "Erreur lors de la génération du rapport" },
      { status: 500 }
    );
  }
}

export async function GET(request: NextRequest) {
  try {
    const authError = await checkAuth(request);
    if (authError) return authError;

    // Période demandée par la vue (mois/annee) + filtre entreprise —
    // mois courant par défaut. Audit reporting 2026-12 : avant, les
    // paramètres étaient ignorés et le PDF décrivait toujours le mois
    // courant, quel que soit le choix dans l'interface.
    const params = rapportParamsSchema.safeParse(
      Object.fromEntries(request.nextUrl.searchParams)
    );
    if (!params.success) {
      return NextResponse.json(
        { erreur: "Paramètres invalides : mois (1-12), année, societeId optionnel." },
        { status: 400 }
      );
    }
    const now = new Date();
    const mois = params.data.mois ?? now.getMonth() + 1;
    const annee = params.data.annee ?? now.getFullYear();
    const societeId = params.data.societeId || undefined;

    const pdfBuffer = await construirePdf(mois, annee, societeId);

    const filename = `rapport-innova-${annee}-${String(mois).padStart(2, "0")}.pdf`;
    return new NextResponse(new Uint8Array(pdfBuffer), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${filename}"`,
      },
    });
  } catch (error) {
    console.error("[REPORT] Erreur:", error);
    return NextResponse.json(
      { erreur: "Erreur lors de la génération du rapport" },
      { status: 500 }
    );
  }
}
