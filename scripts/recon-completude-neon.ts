/**
 * recon-completude-neon.ts — Reconnaissance profonde (LECTURE SEULE) sur Neon.
 * Cherche TOUTES les preuves croisées pour compléter les dossiers, y compris
 * celles que l'audit CI n'exploitait pas :
 *   P1 prestataireLegacy → référentiel Prestataire (match exact unique)
 *   P2 suffixes de saisie « — … » dans le bénéficiaire (artefacts de démo)
 *   P3 N° SS recopiable depuis la fiche assuré liée
 *   P4 gestionnaires identifiables depuis EtapeTraitement (service ↔ gestionnaireId)
 *   P5 champs paiement depuis RapprochementLigne CONFIRME (montant/référence compta)
 *   P6 faits extraits des commentaires d'historique (dates, moyens, NSS) — candidats
 * Sortie : JSON détaillé + résumé console.
 */
import { db } from '../src/lib/db';
import { parserHistorique } from '../src/lib/historique-dossier';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const OUT = process.env.OUT_DIR ?? 'rapport-alignement';
mkdirSync(OUT, { recursive: true });

function normaliser(nom: string): string {
  return `${nom}`.split('—')[0]
    .replace(/\s+/g, ' ').trim()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

async function main() {
  console.log('=== RECON COMPLÉTUDE (lecture seule) ===');

  // ── Identité de la base ──
  const [nbDossiers, nbAssures, nbPrestataires, nbGestionnaires, nbSocietes, nbUtilisateurs, nbEtapes] = await Promise.all([
    db.dossier.count(), db.assure.count(), db.prestataire.count(), db.gestionnaire.count(),
    db.societe.count(), db.utilisateur.count(), db.etapeTraitement.count(),
  ]);
  const parStatut = await db.dossier.groupBy({ by: ['statut'], _count: { _all: true } });
  const gestParService = await db.gestionnaire.groupBy({ by: ['service'], _count: { _all: true } });
  const statutsRappro = await db.rapprochementLigne.groupBy({ by: ['statutRapprochement'], _count: { _all: true } });
  console.log('identite:', { nbDossiers, nbAssures, nbPrestataires, nbGestionnaires, nbSocietes, nbUtilisateurs, nbEtapes });
  console.log('statuts:', parStatut.map(s => `${s.statut}=${s._count._all}`).join(', '));
  console.log('gestionnaires:', gestParService.map(s => `${s.service}=${s._count._all}`).join(', '));
  console.log('rapprochements:', statutsRappro.map(s => `${s.statutRapprochement}=${s._count._all}`).join(', '));

  // ── Dossier cible (identité avec la prod CI) ──
  const cible = await db.dossier.findFirst({
    where: { OR: [{ numeroDossier: 'DOS-2026-000068' }, { numeroDemande: 'RD-CIRCUIT-2026-001' }] },
    include: {
      societe: { select: { nom: true } }, assure: { select: { nom: true, prenom: true, nSS: true } },
      justificatifs: true,
    },
  });

  // ── Référentiels de preuve ──
  const prestataires = await db.prestataire.findMany({ select: { id: true, nom: true, nomNormalise: true, statut: true, actif: true } });
  const parNomPrest = new Map<string, typeof prestataires>();
  for (const p of prestataires) {
    const cle = normaliser(p.nomNormalise ?? p.nom);
    (parNomPrest.get(cle) ?? parNomPrest.set(cle, []).get(cle)!).push(p);
  }
  const assures = await db.assure.findMany({ select: { id: true, nom: true, prenom: true, nSS: true } });
  const parNomAssure = new Map<string, typeof assures>();
  for (const a of assures) {
    const cle = normaliser(`${a.prenom ?? ''} ${a.nom}`.trim() ? `${a.nom} ${a.prenom ?? ''}` : a.nom);
    (parNomAssure.get(cle) ?? parNomAssure.set(cle, []).get(cle)!).push(a);
  }
  const gestionnaires = await db.gestionnaire.findMany({ select: { id: true, nom: true, service: true } });

  // ── Dossiers incomplets + preuves ──
  const dossiers = await db.dossier.findMany({
    where: {
      OR: [
        { assureId: null }, { nSS: null }, { dateSoins: null },
        { prestataireId: null, prestataireLegacy: null },
        { prestataireId: null, prestataireLegacy: { not: null } },
        { gestionnaireAccueilId: null }, { gestionnaireTechniqueId: null }, { gestionnaireComptaId: null },
        { moyenPaiement: null, statut: { in: ['EN_COMPTABILITE', 'TRANSMIS_DCI_COMPTA', 'EN_PAIEMENT', 'PAYE'] } },
        { datePaiement: null, statut: 'PAYE' }, { referencePaiement: null, statut: 'PAYE' }, { montantPaye: null, statut: 'PAYE' },
      ],
    },
    include: {
      societe: { select: { nom: true } }, assure: { select: { id: true, nom: true, prenom: true, nSS: true } },
      createur: { select: { id: true, nom: true, role: true } },
      justificatifs: { select: { id: true, type: true, nomFichier: true, uploadedBy: true, createdAt: true } },
      etapesKpi: { orderBy: { dateAffectation: "asc" } },
      rapprochements: true,
    },
  });
  console.log(`dossiers à examiner: ${dossiers.length}`);

  const candidatsPrest: unknown[] = [];
  const candidatsSuffixe: unknown[] = [];
  const candidatsNSS: unknown[] = [];
  const candidatsGest: unknown[] = [];
  const candidatsPaiement: unknown[] = [];
  const candidatsHistorique: unknown[] = [];
  const photos: Record<string, unknown> = {};

  for (const d of dossiers) {
    const hist = parserHistorique(d.historique);
    photos[d.id] = {
      numeroDossier: d.numeroDossier, statut: d.statut, beneficiaire: d.beneficiaire,
      societe: d.societe?.nom, categorie: d.categorieDossier, source: d.source,
      numeroDemande: d.numeroDemande, nombrePiecesDeclare: d.nombrePiecesDeclare,
      montantReclame: String(d.montantReclame ?? ''), montantPaye: String(d.montantPaye ?? ''),
      assure: d.assure ? `${d.assure.nom} ${d.assure.prenom ?? ''}`.trim() : null,
      assureNSS: d.assure?.nSS ?? null, nSS: d.nSS, dateSoins: d.dateSoins,
      prestataireId: d.prestataireId, prestataireLegacy: d.prestataireLegacy,
      moyenPaiement: d.moyenPaiement, datePaiement: d.datePaiement, referencePaiement: d.referencePaiement,
      gestAccueil: d.gestionnaireAccueilId, gestTechnique: d.gestionnaireTechniqueId, gestCompta: d.gestionnaireComptaId,
      createur: d.createur?.nom ?? null,
      justificatifs: d.justificatifs.map(j => ({ type: j.type, nomFichier: j.nomFichier, createdAt: j.createdAt })),
      etapes: d.etapesKpi.map(e => ({ service: e.service, gestionnaireId: e.gestionnaireId, userId: e.userId, type: e.type, dateAffectation: e.dateAffectation, statutApres: e.statutApres })),
      rapprochements: d.rapprochements.map(r => ({ statut: r.statutRapprochement, montantISA: String(r.montantISA ?? ''), montantCompta: String(r.montantCompta ?? ''), referenceISA: r.referenceISA, referenceCompta: r.referenceCompta, correspondance: r.correspondance })),
      historique: hist.map(h => ({ date: h.date, statut: h.statut, auteur: h.auteur, commentaire: h.commentaire })),
    };

    // P1 — prestataireLegacy → référentiel (match exact unique)
    if (!d.prestataireId && d.prestataireLegacy) {
      const m = parNomPrest.get(normaliser(d.prestataireLegacy)) ?? [];
      if (m.length === 1) candidatsPrest.push({ dossierId: d.id, numeroDossier: d.numeroDossier, legacy: d.prestataireLegacy, prestataireId: m[0].id, prestataire: m[0].nom });
      else candidatsPrest.push({ dossierId: d.id, numeroDossier: d.numeroDossier, legacy: d.prestataireLegacy, matches: m.length, inconclusif: true });
    }
    // P2 — suffixes de saisie
    if (d.beneficiaire && d.beneficiaire.includes('—')) {
      const [nomNettoye, suffixe] = d.beneficiaire.split('—').map(s => s.trim());
      const mAssure = parNomAssure.get(normaliser(nomNettoye)) ?? [];
      candidatsSuffixe.push({
        dossierId: d.id, numeroDossier: d.numeroDossier, beneficiaire: d.beneficiaire,
        nomNettoye, suffixe, assureMatch: mAssure.length === 1 ? { id: mAssure[0].id, nom: `${mAssure[0].nom} ${mAssure[0].prenom ?? ''}`.trim(), nSS: mAssure[0].nSS } : { matches: mAssure.length },
      });
    }
    // P3 — N° SS recopiable
    if (!d.nSS && d.assure?.nSS) {
      candidatsNSS.push({ dossierId: d.id, numeroDossier: d.numeroDossier, nSS: d.assure.nSS, assureId: d.assure.id });
    }
    // P4 — gestionnaires depuis les étapes (dernier gestionnaire non null par service)
    for (const [service, champ] of [['ACCUEIL', 'gestionnaireAccueilId'], ['TECHNIQUE', 'gestionnaireTechniqueId'], ['COMPTABILITE', 'gestionnaireComptaId']] as const) {
      const champDossier = champ === 'gestionnaireAccueilId' ? d.gestionnaireAccueilId : champ === 'gestionnaireTechniqueId' ? d.gestionnaireTechniqueId : d.gestionnaireComptaId;
      if (champDossier) continue;
      const etapesGest = d.etapesKpi.filter(e => e.service === service && e.gestionnaireId);
      const dernieres = etapesGest.slice(-1);
      for (const e of dernieres) {
        const gest = gestionnaires.find(g => g.id === e.gestionnaireId);
        candidatsGest.push({ dossierId: d.id, numeroDossier: d.numeroDossier, service, champ, gestionnaireId: e.gestionnaireId, gestionnaire: gest?.nom ?? 'inconnu', dateAffectation: e.dateAffectation, statutApres: e.statutApres, coherence: gest?.service === service });
      }
    }
    // P5 — paiement depuis rapprochement confirmé
    const rapproConf = d.rapprochements.filter(r => r.statutRapprochement === 'CONFIRME');
    if (rapproConf.length && (!d.moyenPaiement || !d.referencePaiement || (!d.montantPaye && ['PAYE', 'EN_PAIEMENT'].includes(d.statut)))) {
      const r = rapproConf[rapproConf.length - 1];
      if (r.referenceCompta || r.montantCompta) {
        candidatsPaiement.push({ dossierId: d.id, numeroDossier: d.numeroDossier, statut: d.statut, referencePaiement: r.referenceCompta, montantPaye: String(r.montantCompta ?? ''), moyenPaiementPresent: Boolean(d.moyenPaiement) });
      }
    }
    // P6 — faits dans l'historique (candidats non ambigus uniquement)
    const faitDate = hist.map(h => h.commentaire ?? '').join(' ').match(/\b\d{1,2}\/\d{1,2}\/\d{4}\b/g);
    const faitPaiement = hist.map(h => h.commentaire ?? '').join(' ').toLowerCase().match(/\b(virement|chèque|cheque|espèces|especes|mvola|orange money|airtel money)\b/);
    const faitNSS = hist.map(h => h.commentaire ?? '').join(' ').match(/\b\d{12}\b/);
    if ((faitDate || faitPaiement || faitNSS) && (!d.dateSoins || !d.moyenPaiement || !d.nSS)) {
      candidatsHistorique.push({ dossierId: d.id, numeroDossier: d.numeroDossier, datesMentionnees: faitDate, moyenMentionne: faitPaiement?.[0] ?? null, nssMentionne: faitNSS?.[0] ?? null, dateSoinsPresente: Boolean(d.dateSoins), moyenPresent: Boolean(d.moyenPaiement) });
    }
  }

  // ── Cible détaillée ──
  const photoCible = cible ? {
    id: cible.id, numeroDossier: cible.numeroDossier, statut: cible.statut,
    beneficiaire: cible.beneficiaire, societe: cible.societe?.nom,
    assureId: cible.assureId, assure: cible.assure, nSS: cible.nSS,
    dateSoins: cible.dateSoins, prestataireId: cible.prestataireId, prestataireLegacy: cible.prestataireLegacy,
    moyenPaiement: cible.moyenPaiement, nombrePiecesDeclare: cible.nombrePiecesDeclare,
    montantReclame: String(cible.montantReclame ?? ''),
    justificatifs: cible.justificatifs.map(j => ({ type: j.type, nomFichier: j.nomFichier })),
    historique: parserHistorique(cible.historique).map(h => ({ date: h.date, statut: h.statut, auteur: h.auteur, commentaire: h.commentaire })),
  } : { absent: true };

  const rapport = {
    genereLe: new Date().toISOString(), mode: 'lecture-seule',
    identite: { nbDossiers, nbAssures, nbPrestataires, nbGestionnaires, nbSocietes, nbUtilisateurs, nbEtapes },
    parStatut: parStatut.map(s => ({ statut: s.statut, n: s._count._all })),
    gestionnairesParService: gestParService.map(s => ({ service: s.service, n: s._count._all })),
    rapprochementsParStatut: statutsRappro.map(s => ({ statut: s.statutRapprochement, n: s._count._all })),
    dossierCible: photoCible,
    candidats: {
      P1_prestataire: candidatsPrest, P2_suffixe_beneficiaire: candidatsSuffixe, P3_nSS: candidatsNSS,
      P4_gestionnaires_etapes: candidatsGest, P5_paiement_rapprochement: candidatsPaiement, P6_historique: candidatsHistorique,
    },
    photos: photos,
  };
  const f = join(OUT, `recon-neon-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  writeFileSync(f, JSON.stringify(rapport, null, 2));
  console.log('cible:', JSON.stringify(photoCible).slice(0, 600));
  console.log('P1 prestataire:', JSON.stringify(candidatsPrest).slice(0, 500));
  console.log('P2 suffixes:', JSON.stringify(candidatsSuffixe).slice(0, 700));
  console.log('P3 nSS:', candidatsNSS.length, 'P4 gest:', JSON.stringify(candidatsGest).slice(0, 700));
  console.log('P5 paiement:', JSON.stringify(candidatsPaiement).slice(0, 500));
  console.log('P6 historique:', JSON.stringify(candidatsHistorique).slice(0, 700));
  console.log('rapport:', f);
  await db.$disconnect();
}

main().catch((e) => { console.error('ECHEC :', String(e).slice(0, 1200)); process.exit(1); });
