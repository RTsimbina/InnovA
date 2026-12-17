import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';

export interface ReportData {
  periode: string;
  direction: {
    totalRecus: number;
    totalTraites: number;
    totalPayes: number;
    totalRejetes: number;
    delaiMoyenGlobal: number;
    montantTotalReclame: number;
    montantTotalPaye: number;
    tauxRejet: number;
  };
  parSociete: {
    societeNom: string;
    nbDossiers: number;
    montantReclame: number;
    montantPaye: number;
  }[];
  volumeMensuel: {
    mois: string;
    nbDossiers: number;
  }[];
  /** Appels de fonds de la période (date d'appel ∈ mois) — mêmes statuts que les tableaux. */
  appelsDeFonds: {
    total: number;
    nombreRegles: number;
    montantRegles: number;
    nombreEnAttente: number;
    montantEnAttente: number;
    nombreAnnules: number;
    lignes: {
      societeNom: string;
      contrat: string;
      montant: number;
      statut: string;
      dateAppel: string;
    }[];
  };
  /** Fonds disponibles par contrat — règle de calcul UNIQUE budget-contrats.ts (appels non annulés). */
  fondsDisponibles: {
    totalBudget: number;
    totalUtilise: number;
    totalSolde: number;
    lignes: {
      societeNom: string;
      reference: string;
      budget: number;
      utilise: number;
      solde: number;
      taux: number;
    }[];
  };
  dateGeneration: string;
}

function formatMontant(n: number): string {
  return new Intl.NumberFormat('fr-FR').format(n) + ' Ar';
}

export async function genererRapportMensuel(data: ReportData): Promise<Buffer> {
  const doc = new jsPDF();

  // ─── En-tête ──────────────────────────────────────────────
  doc.setFontSize(18);
  doc.setFont('helvetica', 'bold');
  doc.text('InnovA — Rapport Mensuel', 14, 20);

  doc.setFontSize(12);
  doc.setFont('helvetica', 'normal');
  doc.text(`Période : ${data.periode}`, 14, 28);

  // ─── Section 1 : Indicateurs Globaux ──────────────────────
  doc.setFontSize(14);
  doc.setFont('helvetica', 'bold');
  doc.text('Indicateurs Globaux', 14, 40);

  const indicateursRows: [string, string][] = [
    ['Total reçus', String(data.direction.totalRecus)],
    ['Total traités', String(data.direction.totalTraites)],
    ['Total payés', String(data.direction.totalPayes)],
    ['Total rejetés', String(data.direction.totalRejetes)],
    ['Délai moyen (jours)', String(data.direction.delaiMoyenGlobal)],
    ['Montant réclamé', formatMontant(data.direction.montantTotalReclame)],
    ['Montant payé', formatMontant(data.direction.montantTotalPaye)],
    ['Taux de rejet', data.direction.tauxRejet + ' %'],
  ];

  autoTable(doc, {
    startY: 44,
    head: [['Indicateur', 'Valeur']],
    body: indicateursRows,
    theme: 'grid',
    headStyles: { fillColor: [37, 99, 235], textColor: 255, fontStyle: 'bold' },
    styles: { fontSize: 10, cellPadding: 3 },
    columnStyles: {
      0: { fontStyle: 'bold', cellWidth: 80 },
      1: { halign: 'right', cellWidth: 90 },
    },
  });

  // ─── Section 2 : Volume Mensuel ──────────────────────────
  const volumeBody = data.volumeMensuel.map((v) => [v.mois, String(v.nbDossiers)]);

  const volumeY = (doc as any).lastAutoTable?.finalY
    ? (doc as any).lastAutoTable.finalY + 14
    : 110;

  doc.setFontSize(14);
  doc.setFont('helvetica', 'bold');
  doc.text('Volume Mensuel', 14, volumeY);

  autoTable(doc, {
    startY: volumeY + 4,
    head: [['Mois', 'Nb Dossiers']],
    body: volumeBody,
    theme: 'grid',
    headStyles: { fillColor: [37, 99, 235], textColor: 255, fontStyle: 'bold' },
    styles: { fontSize: 10, cellPadding: 3 },
    columnStyles: {
      0: { cellWidth: 100 },
      1: { halign: 'right', cellWidth: 70 },
    },
  });

  // ─── Section 3 : Performance par Société ─────────────────
  const societeBody = data.parSociete.map((s) => [
    s.societeNom,
    String(s.nbDossiers),
    formatMontant(s.montantReclame),
    formatMontant(s.montantPaye),
  ]);

  const societeY = (doc as any).lastAutoTable?.finalY
    ? (doc as any).lastAutoTable.finalY + 14
    : 180;

  doc.setFontSize(14);
  doc.setFont('helvetica', 'bold');
  doc.text('Performance par Société', 14, societeY);

  autoTable(doc, {
    startY: societeY + 4,
    head: [['Société', 'Dossiers', 'Réclamé (Ar)', 'Payé (Ar)']],
    body: societeBody,
    theme: 'grid',
    headStyles: { fillColor: [37, 99, 235], textColor: 255, fontStyle: 'bold' },
    styles: { fontSize: 10, cellPadding: 3 },
    columnStyles: {
      0: { cellWidth: 50 },
      1: { halign: 'right', cellWidth: 30 },
      2: { halign: 'right', cellWidth: 45 },
      3: { halign: 'right', cellWidth: 45 },
    },
  });

  // ─── Section 4 : Appels de fonds de la période ────────────
  // Audit reporting 2026-12 : le rapport promet « appels de fonds réglés »
  // et « fonds disponibles » — sections désormais réellement produites,
  // avec les MÊMES règles de calcul et la MÊME période que les tableaux de
  // l'application (statuts, appels non annulés, bornes Antananarivo).
  const a = data.appelsDeFonds;
  const appelsResume: [string, string][] = [
    ['Appels du mois', String(a.total)],
    ['Réglés', `${a.nombreRegles} — ${formatMontant(a.montantRegles)}`],
    ['En attente', `${a.nombreEnAttente} — ${formatMontant(a.montantEnAttente)}`],
    ['Annulés', String(a.nombreAnnules)],
  ];

  const appelsY = (doc as any).lastAutoTable?.finalY
    ? (doc as any).lastAutoTable.finalY + 14
    : 180;

  doc.setFontSize(14);
  doc.setFont('helvetica', 'bold');
  doc.text('Appels de Fonds de la Période', 14, appelsY);

  autoTable(doc, {
    startY: appelsY + 4,
    head: [['Résumé', 'Valeur']],
    body: appelsResume,
    theme: 'grid',
    headStyles: { fillColor: [37, 99, 235], textColor: 255, fontStyle: 'bold' },
    styles: { fontSize: 10, cellPadding: 3 },
    columnStyles: {
      0: { fontStyle: 'bold', cellWidth: 80 },
      1: { halign: 'right', cellWidth: 90 },
    },
  });

  const appelsLignes = data.appelsDeFonds.lignes.map((l) => [
    l.societeNom,
    l.contrat,
    l.dateAppel,
    formatMontant(l.montant),
    l.statut,
  ]);

  autoTable(doc, {
    // Chaînage explicite sous le tableau récapitulatif (même pagination).
    startY: (doc as any).lastAutoTable?.finalY ? (doc as any).lastAutoTable.finalY + 6 : undefined,
    head: [['Société', 'Contrat', 'Date appel', 'Montant', 'Statut']],
    body: data.appelsDeFonds.lignes.length > 0
      ? appelsLignes
      : [['—', '—', '—', '—', 'Aucun appel de fonds sur la période']],
    theme: 'grid',
    headStyles: { fillColor: [37, 99, 235], textColor: 255, fontStyle: 'bold' },
    styles: { fontSize: 9, cellPadding: 2 },
    columnStyles: {
      0: { cellWidth: 45 },
      1: { cellWidth: 35 },
      2: { cellWidth: 25 },
      3: { halign: 'right', cellWidth: 35 },
      4: { cellWidth: 30 },
    },
  });

  // ─── Section 5 : Fonds disponibles par contrat ────────────
  const f = data.fondsDisponibles;
  const fondsLignes = f.lignes.map((l) => [
    l.societeNom,
    l.reference,
    formatMontant(l.budget),
    formatMontant(l.utilise),
    formatMontant(l.solde),
    l.taux + ' %',
  ]);

  const fondsY = (doc as any).lastAutoTable?.finalY
    ? (doc as any).lastAutoTable.finalY + 14
    : 180;

  doc.setFontSize(14);
  doc.setFont('helvetica', 'bold');
  doc.text('Fonds Disponibles par Contrat', 14, fondsY);

  autoTable(doc, {
    startY: fondsY + 4,
    head: [['Société', 'Référence', 'Budget annuel', 'Utilisé', 'Solde disponible', 'Taux']],
    body: f.lignes.length > 0 ? fondsLignes : [['—', '—', '—', '—', 'Aucun contrat', '—']],
    // Ligne TOTAL en vrai pied de tableau (tfoot — styles appliqués).
    foot: f.lignes.length > 0 ? [[
      'TOTAL',
      '',
      formatMontant(f.totalBudget),
      formatMontant(f.totalUtilise),
      formatMontant(f.totalSolde),
      f.totalBudget > 0 ? Math.round((f.totalUtilise / f.totalBudget) * 100) + ' %' : '0 %',
    ]] : undefined,
    theme: 'grid',
    headStyles: { fillColor: [37, 99, 235], textColor: 255, fontStyle: 'bold' },
    footStyles: { fontStyle: 'bold', fillColor: [241, 245, 249], textColor: 20 },
    styles: { fontSize: 9, cellPadding: 2 },
    columnStyles: {
      0: { cellWidth: 40 },
      1: { cellWidth: 30 },
      2: { halign: 'right', cellWidth: 30 },
      3: { halign: 'right', cellWidth: 30 },
      4: { halign: 'right', cellWidth: 30 },
      5: { halign: 'right', cellWidth: 15 },
    },
  });

  // ─── Pied de page ────────────────────────────────────────
  const pageHeight = doc.internal.pageSize.height;
  doc.setFontSize(9);
  doc.setFont('helvetica', 'italic');
  doc.text(
    `Document généré automatiquement par InnovA — ${data.dateGeneration}`,
    14,
    pageHeight - 10
  );

  // Retourner le PDF sous forme de Buffer
  const arrayBuffer = doc.output('arraybuffer');
  return Buffer.from(arrayBuffer);
}