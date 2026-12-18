import { NextRequest, NextResponse } from "next/server";
import { checkAuth } from "@/lib/authorize";
import { perimetreDepuisHeaders, refuserHorsPerimetre } from "@/lib/data-isolation";
import { db } from "@/lib/db";
import { genererRapportMensuel, type ReportData } from "@/lib/generate-report";
import { round2, getAvgDelaiPaiement, getMonthlyVolume } from "@/lib/kpi-queries";
import { enNombre } from "@/lib/money";
import { calculerBudgetContrat } from "@/lib/budget-contrats";
import { APPEL_FONDS_STATUTS } from "@/lib/statuts";
import { calculePlage, partiesLocales } from "@/lib/periodes";
import { z } from "zod";

const MOIS_NOMS = ["Janvier", "Février", "Mars", "Avril", "Mai", "Juin", "Juillet", "Août", "Septembre", "Octobre", "Novembre", "Décembre"];

const LABEL_APPEL: Record<string, string> = Object.fromEntries(
  APPEL_FONDS_STATUTS.map((s) => [s.valeur, s.label])
);

/**
 * Paramètres de période (audit reporting 2026-12) : mois 1-12 et année
 * validés — avant, parseInt acceptait NaN (mois=abc), 0 ou 13 et produisait
 * soit des bornes Invalid Date envoyées à la base, soit un libellé
 * « undefined » ; aucun 400 n'était renvoyé. Aucun recours silencieux à la
 * période courante pour des paramètres fournis mais invalides.
 */
const periodeParamsSchema = z.object({
  mois: z.coerce.number().int().min(1).max(12).optional(),
  annee: z.coerce.number().int().min(2000).max(2100).optional(),
});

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

    // ─── Validation de la période : 400 explicite si invalide ────────────
    // (audit 2026-12 : parseInt non validé — « mois=13 » ou « mois=abc »
    // généraient un rapport faux au lieu d'un refus clair)
    const searchParams = new URL(request.url).searchParams;
    const parsedPeriode = periodeParamsSchema.safeParse(Object.fromEntries(searchParams));
    if (!parsedPeriode.success) {
      return NextResponse.json(
        { erreur: "Paramètres invalides : mois (1-12) et année (2000-2100) requis." },
        { status: 400 }
      );
    }
    const { mois, annee } = parsedPeriode.data;

    // Absence TOTALE des paramètres → période courante au fuseau de la
    // plateforme (comportement par défaut assumé, documenté). Paramètres
    // présents mais incomplets (un seul des deux) → 400 : jamais de mélange
    // « mois fourni + année courante » qui masquerait une erreur d'appel.
    const maintenant = partiesLocales(new Date());
    const moisEffectif = mois ?? (searchParams.has("annee") ? undefined : maintenant.mois);
    const anneeEffective = annee ?? (searchParams.has("mois") ? undefined : maintenant.annee);
    if (!moisEffectif || !anneeEffective) {
      return NextResponse.json(
        { erreur: "Paramètres incomplets : fournir mois ET année, ou aucun des deux." },
        { status: 400 }
      );
    }

    const societe = await db.societe.findUnique({
      where: { id },
      include: { contrats: { include: { appelsDeFonds: { select: { montant: true, statut: true } } } } },
    });
    if (!societe) return NextResponse.json({ erreur: "Société non trouvée" }, { status: 404 });

    // Bornes du mois en fuseau Antananarivo (UTC+3 fixe) — fonction PARTAGÉE
    // calculePlage (periodes.ts), MÊME convention que les agrégats
    // kpi-queries, le module reporting et le filtre de période de
    // l'application (fin de la duplication de bornes en heure serveur).
    const plageMois = calculePlage({ mode: "MENSUEL", annee: anneeEffective, index: moisEffectif });
    if (!plageMois) {
      return NextResponse.json(
        { erreur: "Paramètres invalides : période mensuelle introuvable." },
        { status: 400 }
      );
    }
    const start = plageMois.debut;
    const end = plageMois.fin;
    const where = { societeId: id, dateReception: { gte: start, lt: end } };

    // 5 requêtes parallèles : agrégats, statuts, bénéficiaires, appels du
    // mois + délai moyen et volume mensuel de CETTE société (audit 2026-12 :
    // le délai moyen était codé en dur à 0 et le volume mensuel vide).
    const [sums, statutRows, benefRows, appelsMois, delaiMoyen, volumeAnnee] = await Promise.all([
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
      // Délai moyen de paiement de CETTE société sur le mois du rapport
      // (définition métier documentée dans kpi-queries.ts : moyenne en
      // jours de datePaiement − dateReception sur les dossiers PAYE reçus
      // dans la période — avant : 0 codé en dur).
      getAvgDelaiPaiement(plageMois, id),
      // Volume mensuel de l'année de CETTE société (la section « Volume
      // Mensuel » du PDF est désormais remplie et cohérente avec la société).
      getMonthlyVolume(anneeEffective, null, id),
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
      periode: `${MOIS_NOMS[moisEffectif - 1]} ${anneeEffective} — ${societe.nom}`,
      direction: {
        totalRecus: sums._count,
        totalTraites: (statutMap["VALIDE"] || 0) + (statutMap["PAYE"] || 0),
        totalPayes: statutMap["PAYE"] || 0,
        totalRejetes,
        delaiMoyenGlobal: delaiMoyen,
        montantTotalReclame: round2(enNombre(sums._sum.montantReclame) ?? 0),
        montantTotalPaye: round2(enNombre(sums._sum.montantPaye) ?? 0),
        tauxRejet: sums._count > 0 ? Math.round((totalRejetes / sums._count) * 100) : 0,
      },
      parSociete: [{
        societeNom: societe.nom,
        nbDossiers: sums._count,
        montantReclame: round2(enNombre(sums._sum.montantReclame) ?? 0),
        montantPaye: round2(enNombre(sums._sum.montantPaye) ?? 0),
      }],
      volumeMensuel: volumeAnnee,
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
    const filename = `rapport-${societe.nom.replace(/\s+/g, "_")}-${anneeEffective}-${String(moisEffectif).padStart(2, "0")}.pdf`;
    return new NextResponse(new Uint8Array(pdfBuffer), {
      headers: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${filename}"` },
    });
  } catch (error) {
    console.error("[RAPPORT ENTREPRISE] Erreur:", error);
    return NextResponse.json({ erreur: "Erreur" }, { status: 500 });
  }
}
