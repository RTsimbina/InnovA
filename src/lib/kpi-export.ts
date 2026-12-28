/**
 * kpi-export.ts — Exports Excel et PDF du module KPI.
 * SOURCE UNIQUE : consomme le résultat du moteur kpi-performance (même bundle
 * que le tableau de bord) — cohérence dashboard ↔ exports garantie (§12).
 *
 * UNITÉ : toutes les durées sont en JOURS OUVRES (jours travaillés du
 * calendrier de l'entreprise, week-ends et jours fériés non travaillés
 * exclus, suspensions déduites) — même unité que l'interface et les alertes.
 */

import ExcelJS from 'exceljs';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import type { KpiGlobal, AlertesKpi } from './kpi-performance';

export interface DonneesExportKpi {
  periode: string;
  generePar: string;
  global: KpiGlobal;
  alertes: AlertesKpi;
  /** Versions d'objectifs recouvrant la période analysée (dates d'entrée en
   *  vigueur incluses — §9 : objectifs applicables + traçabilité). */
  objectifs?: ObjectifExportLigne[];
}

export interface ObjectifExportLigne {
  service: string;
  typeDossier: string | null;
  delaiMinutes: number | null;
  delaiJoursOuvres: number | null;
  valideDu?: Date;
  valideAu?: Date | null;
}

const pct = (v: number | null) => (v === null ? '—' : `${v.toFixed(1)} %`);
/**
 * Durées du module : JOURS OUVRES fractionnaires, unité homogène (0,5 jour
 * ouvré = 4 h ouvrées ; 1 jour ouvré = une journée travaillée). Les valeurs en
 * jours ouvrés restent NUMÉRIQUES dans Excel (cellules triables), l'unité étant
 * portée par l'en-tête de colonne.
 */
const jour = (v: number | null) =>
  v === null ? '—' : v.toLocaleString('fr-FR', { maximumFractionDigits: 2 });
const jourPdf = (v: number | null) =>
  v === null ? '—' : `${v.toLocaleString('fr-FR', { maximumFractionDigits: 2 })} ${v > 1 ? 'jours ouvrés' : 'jour ouvré'}`;

/** Cible d'une version d'objectif, dans son unité d'origine (jamais convertie). */
const cibleObjectif = (o: ObjectifExportLigne): string =>
  o.delaiJoursOuvres !== null && o.delaiJoursOuvres !== undefined
    ? `${o.delaiJoursOuvres.toLocaleString('fr-FR', { maximumFractionDigits: 2 })} j ouvré${o.delaiJoursOuvres > 1 ? 's' : ''}`
    : `${o.delaiMinutes ?? '—'} min (historique)`;

/** Feuille « Objectifs » : chaque version avec sa fenêtre de validité (§9). */
function lignesObjectifsExport(objectifs: ObjectifExportLigne[]): Record<string, unknown>[] {
  if (objectifs.length === 0) {
    return [{ Service: '—', 'Type de dossier': '', 'Délai cible': 'Aucun objectif enregistré', 'En vigueur du': '', Au: '', Statut: '' }];
  }
  return objectifs.map((o) => ({
    Service: o.service,
    'Type de dossier': o.typeDossier ?? 'Tous',
    'Délai cible': cibleObjectif(o),
    'En vigueur du': o.valideDu ? o.valideDu.toLocaleDateString('fr-FR') : '—',
    Au: o.valideAu ? o.valideAu.toLocaleDateString('fr-FR') : 'en vigueur',
    Statut: o.valideAu ? 'Version historique' : 'En vigueur',
  }));
}

/** Classeur Excel : Synthèse, Services, Collaborateurs, Alertes. */
export async function genererExcelKpi(d: DonneesExportKpi): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'InnovA — Module KPI';

  const addSheet = (name: string, rows: Record<string, unknown>[], widths: number[]) => {
    const ws = wb.addWorksheet(name);
    if (rows.length > 0) {
      ws.columns = Object.keys(rows[0]).map((h, i) => ({
        header: h, key: h, width: widths[i] ?? 16,
      }));
      for (const r of rows) ws.addRow(r);
      ws.getRow(1).font = { bold: true };
      ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF529286' } };
      ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    }
    return ws;
  };

  addSheet('Synthèse', [
    { Indicateur: 'Période', Valeur: d.periode },
    { Indicateur: 'Généré par', Valeur: d.generePar },
    { Indicateur: 'Dossiers traités', Valeur: d.global.totalTraites },
    { Indicateur: 'Dossiers affectés', Valeur: d.global.totalAffectes },
    { Indicateur: 'Dossiers traités dans les délais', Valeur: d.global.traitesDansLesDelais },
    { Indicateur: 'Dossiers traités hors délais', Valeur: d.global.traitesHorsDelais },
    { Indicateur: 'Dossiers en cours', Valeur: d.global.enCours },
    { Indicateur: 'Dossiers en retard', Valeur: d.global.enRetard },
    { Indicateur: 'Délai moyen de traitement (jours ouvrés)', Valeur: jour(d.global.delaiMoyenTraitementJoursOuvres) },
    { Indicateur: 'Délai médian de traitement (jours ouvrés)', Valeur: jour(d.global.delaiMedianTraitementJoursOuvres) },
    { Indicateur: 'Délai moyen de responsabilité (jours ouvrés)', Valeur: jour(d.global.delaiMoyenResponsabiliteJoursOuvres) },
    { Indicateur: 'Taux de respect des délais', Valeur: pct(d.global.tauxRespectDelais) },
    { Indicateur: 'Taux de retour pour correction', Valeur: pct(d.global.tauxRetourCorrection) },
  ], [46, 26]);

  addSheet('Par service', d.global.parService.map((s) => ({
    Service: s.service, 'Dossiers traités': s.traites, 'Dans les délais': s.traitesDansLesDelais,
    'Hors délais': s.traitesHorsDelais, 'En cours': s.enCours,
    'En retard': s.enRetard, 'Temps moyen (jours ouvrés)': jour(s.tempsMoyenTraitementJoursOuvres),
    'Délai médian (jours ouvrés)': jour(s.delaiMedianTraitementJoursOuvres),
    'Taux respect': pct(s.tauxRespectDelais), 'Taux retours': pct(s.tauxRetourCorrection),
  })), [18, 14, 13, 12, 10, 10, 22, 22, 13, 13]);

  addSheet('Collaborateurs', d.global.parCollaborateur.map((c) => ({
    Collaborateur: c.nom ?? c.userId, Service: c.service ?? '',
    'Affectés': c.attribues, 'Traités': c.traites, 'En cours': c.enCours,
    'En retard': c.enRetard, 'Prise en charge moy. (jours ouvrés)': jour(c.delaiMoyenPriseEnChargeJoursOuvres),
    'Traitement moy. (jours ouvrés)': jour(c.tempsMoyenTraitementJoursOuvres),
    'Traitement médian (jours ouvrés)': jour(c.delaiMedianTraitementJoursOuvres),
    'Taux respect': pct(c.tauxRespectDelais), 'Taux retours': pct(c.tauxRetourCorrection),
  })), [28, 16, 10, 10, 10, 10, 26, 26, 26, 13, 13]);

  const alertes: Record<string, unknown>[] = [];
  // Jours OUVRES écoulés depuis la prise en charge — dossiers encore en cours,
  // même unité jour ouvré que le reste du module.
  for (const a of d.alertes.dossiersDepasses) alertes.push({ Type: 'Dossier dépassé', Dossier: a.numeroDossier, Service: a.service, Détail: `${a.pourcentageObjectif} % de l'objectif — prise en charge il y a ${jourPdf(a.joursOuvresEcoules)}` });
  for (const a of d.alertes.dossiersProches) alertes.push({ Type: 'Proche de la cible', Dossier: a.numeroDossier, Service: a.service, Détail: `${a.pourcentageObjectif} % de l'objectif — prise en charge il y a ${jourPdf(a.joursOuvresEcoules)}` });
  for (const a of d.alertes.accumulations) alertes.push({ Type: 'Accumulation', Dossier: '', Service: a.service, Détail: `${a.nbOuverts} ouverts (seuil ${a.seuil})` });
  for (const a of d.alertes.degradations) alertes.push({ Type: 'Dégradation du taux', Dossier: '', Service: a.service, Détail: `${a.tauxPrecedent} % → ${a.tauxActuel} % (seuil ${a.seuil} pts)` });
  for (const a of d.alertes.hausseRetours) alertes.push({ Type: 'Hausse des retours', Dossier: '', Service: a.service, Détail: `${a.taux} % (seuil ${a.seuil} %)` });
  addSheet('Alertes', alertes.length > 0 ? alertes : [{ Type: '—', Dossier: '', Service: '', Détail: 'Aucune alerte' }], [24, 22, 16, 46]);

  // §9 — objectifs applicables à la période analysée, avec dates d'entrée en
  // vigueur (les versions sont présentées dans leur unité d'origine).
  addSheet('Objectifs', lignesObjectifsExport(d.objectifs ?? []), [18, 16, 22, 14, 14, 18]);

  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf);
}

/** PDF : synthèse + tableaux services/collaborateurs (jsPDF + autotable). */
export function genererPdfKpi(d: DonneesExportKpi): Buffer {
  const doc = new jsPDF();
  doc.setFontSize(16);
  doc.setFont('helvetica', 'bold');
  doc.text('InnovA — Performance des collaborateurs', 14, 18);
  doc.setFontSize(10);
  doc.setFont('helvetica', 'normal');
  doc.text(`Période : ${d.periode}   —   Généré par : ${d.generePar}`, 14, 26);
  doc.setFontSize(8);
  doc.text('Durées exprimées en jours ouvrés (week-ends, jours fériés non travaillés et suspensions exclus).', 14, 31);

  autoTable(doc, {
    startY: 36,
    head: [['Indicateur', 'Valeur']],
    body: [
      ['Dossiers traités', String(d.global.totalTraites)],
      ['Dossiers traités dans les délais', String(d.global.traitesDansLesDelais)],
      ['Dossiers traités hors délais', String(d.global.traitesHorsDelais)],
      ['Dossiers en cours', String(d.global.enCours)],
      ['Dossiers en retard', String(d.global.enRetard)],
      ['Délai moyen de traitement (jours ouvrés)', jourPdf(d.global.delaiMoyenTraitementJoursOuvres)],
      ['Délai médian de traitement (jours ouvrés)', jourPdf(d.global.delaiMedianTraitementJoursOuvres)],
      ['Taux de respect des délais', pct(d.global.tauxRespectDelais)],
      ['Taux de retour pour correction', pct(d.global.tauxRetourCorrection)],
    ],
    styles: { fontSize: 9 },
    headStyles: { fillColor: [82, 146, 134] },
  });

  autoTable(doc, {
    head: [['Service', 'Traités', 'Dans les délais', 'Hors délais', 'En cours', 'En retard', 'Moy. (j ouvrés)', 'Médian (j ouvrés)', 'Respect']],
    body: d.global.parService.map((s) => [s.service, String(s.traites), String(s.traitesDansLesDelais), String(s.traitesHorsDelais),
      String(s.enCours), String(s.enRetard),
      jourPdf(s.tempsMoyenTraitementJoursOuvres), jourPdf(s.delaiMedianTraitementJoursOuvres), pct(s.tauxRespectDelais)]),
    styles: { fontSize: 8 },
    headStyles: { fillColor: [82, 146, 134] },
  });

  // §9 — objectifs applicables à la période (dates d'entrée en vigueur).
  if (d.objectifs && d.objectifs.length > 0) {
    autoTable(doc, {
      head: [['Service', 'Type de dossier', 'Délai cible', 'En vigueur du', 'Au']],
      body: d.objectifs.map((o) => [o.service, o.typeDossier ?? 'Tous', cibleObjectif(o),
        o.valideDu ? o.valideDu.toLocaleDateString('fr-FR') : '—',
        o.valideAu ? o.valideAu.toLocaleDateString('fr-FR') : 'en vigueur']),
      styles: { fontSize: 8 },
      headStyles: { fillColor: [82, 146, 134] },
    });
  }

  autoTable(doc, {
    head: [['Collaborateur', 'Service', 'Affectés', 'Traités', 'Retard', 'Respect', 'Retours']],
    body: d.global.parCollaborateur.map((c) => [c.nom ?? c.userId, c.service ?? '', String(c.attribues),
      String(c.traites), String(c.enRetard), pct(c.tauxRespectDelais), pct(c.tauxRetourCorrection)]),
    styles: { fontSize: 8 },
    headStyles: { fillColor: [82, 146, 134] },
  });

  return Buffer.from(doc.output('arraybuffer'));
}
