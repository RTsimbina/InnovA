/**
 * audit-completude.ts — Complétude des dossiers : audit croisé et correction
 * contrôlée (mandat « informations incomplètes » du 16/12/2026).
 * ────────────────────────────────────────────────────────────────────────────
 * La logique d'affichage (src/lib/completude-dossier.ts) est SAINNE : les
 * « à renseigner » reflètent des données réellement absentes en base. Ce
 * script cherche les PREUVES internes pour compléter, sans jamais inventer :
 *   - assureId : fiche Assure dont le nom+prénom normalisé correspond
 *     EXACTEMENT au bénéficiaire du dossier, UNIQUEMENT si le match est unique
 *     (preuve = référentiel assurés) ;
 *   - nSS : copié depuis la fiche assuré liée (source d'autorité) si le
 *     dossier n'en a pas ;
 *   - gestionnaireAccueilId : référentiel Gestionnaire (service ACCUEIL) dont
 *     le nom correspond EXACTEMENT au créateur du dossier, si unique ;
 *   - dateSoins, prestataire, moyenPaiement, pièces, gestionnaires
 *     Technique/Comptabilité : AUCUNE source interne fiable → intervention
 *     humaine listée (le dépôt/scanner et les affectations sont des actes
 *     humains — rien n'est déduit).
 *
 * Modes :
 *   --mode=audit     LECTURE SEULE — rapport JSON du dossier cible + vue
 *                    globale des dossiers incomplets + candidats prouvés ;
 *   --mode=corriger  pose UNIQUEMENT les liens prouvés (backup JSON avant
 *                    écriture, transaction, journal HistoriqueParametre +
 *                    historique du dossier append-only, rapport des
 *                    enregistrements modifiés).
 *
 * Usage :
 *   DATABASE_URL="postgresql://…" npx tsx scripts/audit-completude.ts --mode=audit|corriger --dossier=RD-CIRCUIT-2026-001 --out=rapport-completude
 */

import { db } from '../src/lib/db';
import { parserHistorique, serialiserHistorique, validerEntreeHistorique } from '../src/lib/historique-dossier';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const mode = args.find(a => a.startsWith('--mode='))?.split('=')[1] ?? 'audit';
const dossierCible = args.find(a => a.startsWith('--dossier='))?.split('=')[1] ?? 'RD-CIRCUIT-2026-001';
const outDir = args.find(a => a.startsWith('--out='))?.split('=')[1] ?? 'rapport-completude';

if (!['audit', 'corriger'].includes(mode)) {
  console.error('Mode inconnu : audit | corriger');
  process.exit(2);
}

const OPERATION_ID = `completude-${new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14)}`;
const AUTEUR = 'Complétude des dossiers (script contrôlé 16/12/2026)';
const DOSSIERS_VERROUILLES = new Set(['PAYE', 'REJETE']);

/**
 * Normalisation identique au moteur : accents retirés, espaces réduits.
 * Suffixe de saisie : la partie après « — » (tiret cadratin) est un
 * commentaire de saisie (ex. « RAKOTO Jean — circuit RECU 2026 »), pas une
 * identité — retirée pour la RECHERCHE uniquement ; la valeur posée reste
 * l'ID de la fiche trouvée, jamais le nom nettoyé.
 */
function normaliser(nom: string, suffixe: string | null | undefined = ''): string {
  return `${nom} ${suffixe ?? ''}`
    .split('—')[0]
    .replace(/\s+/g, ' ').trim()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

interface ChampPosé { champ: string; ancien: string | null; nouveau: string; preuve: string }

async function main() {
  console.log(`[completude] mode=${mode} opération=${OPERATION_ID}`);
  mkdirSync(outDir, { recursive: true });

  // ─── 1. Référentiels de preuve (lecture) ───────────────────────────────────
  const assurances = await db.assure.findMany({
    select: { id: true, nom: true, prenom: true, nSS: true },
  });
  const parNomAssure = new Map<string, typeof assurances>();
  for (const a of assurances) {
    const cle = normaliser(a.nom, a.prenom);
    const liste = parNomAssure.get(cle) ?? [];
    liste.push(a);
    parNomAssure.set(cle, liste);
  }
  const gestionnairesAccueil = await db.gestionnaire.findMany({
    where: { service: 'ACCUEIL' },
    select: { id: true, nom: true, service: true },
  });

  // ─── 2. Dossiers incomplets (lecture) ──────────────────────────────────────
  const dossiers = await db.dossier.findMany({
    where: {
      OR: [
        { assureId: null }, { nSS: null }, { dateSoins: null },
        { prestataireId: null, prestataireLegacy: null },
        { gestionnaireAccueilId: null }, { gestionnaireTechniqueId: null }, { gestionnaireComptaId: null },
      ],
    },
    select: {
      id: true, numeroDossier: true, statut: true, source: true,
      beneficiaire: true, categorieDossier: true, numeroDemande: true,
      nombrePiecesDeclare: true, montantReclame: true,
      assureId: true, assure: { select: { id: true, nom: true, prenom: true, nSS: true } },
      nSS: true, societe: { select: { nom: true } },
      dateSoins: true, prestataireId: true, prestataireLegacy: true,
      moyenPaiement: true,
      gestionnaireAccueilId: true, gestionnaireAccueil: { select: { nom: true } },
      gestionnaireTechniqueId: true, gestionnaireTechnique: { select: { nom: true } },
      gestionnaireComptaId: true, gestionnaireCompta: { select: { nom: true } },
      createur: { select: { id: true, nom: true, role: true } },
      historique: true, createdAt: true,
      justificatifs: { select: { id: true, type: true, nomFichier: true } },
    },
  });
  console.log(`[completude] ${dossiers.length} dossier(s) incomplet(s)`);

  const candidatsAssure: unknown[] = [];
  const candidatsAccueil: unknown[] = [];
  const candidatsNSS: unknown[] = [];
  const humain: unknown[] = [];
  const plan: Record<string, ChampPosé[]> = {};
  const backup: Record<string, unknown> = {};

  for (const d of dossiers) {
    const maj = plan[d.id] ??= [];
    const verrouille = DOSSIERS_VERROUILLES.has(d.statut);
    const chiffres = d.justificatifs.length;

    // A. Fiche assuré — match EXACT unique du bénéficiaire dans le référentiel.
    if (!d.assureId && d.beneficiaire) {
      const cle = normaliser(d.beneficiaire);
      const matches = parNomAssure.get(cle) ?? [];
      if (matches.length === 1 && !verrouille) {
        maj.push({ champ: 'assureId', ancien: null, nouveau: matches[0].id, preuve: `Référentiel assurés — correspondance exacte unique après retrait du suffixe de saisie « — … » : ${matches[0].nom}${matches[0].prenom ? ' ' + matches[0].prenom : ''}` });
        candidatsAssure.push({ dossierId: d.id, numeroDossier: d.numeroDossier, beneficiaire: d.beneficiaire, assureId: matches[0].id, assure: `${matches[0].nom} ${matches[0].prenom ?? ''}`.trim() });
      } else if (matches.length === 0) {
        humain.push({ dossierId: d.id, numeroDossier: d.numeroDossier, champ: 'assure', raison: `Bénéficiaire « ${d.beneficiaire} » absent du référentiel assurés — identité réelle à vérifier hors base` });
      } else if (matches.length > 1) {
        humain.push({ dossierId: d.id, numeroDossier: d.numeroDossier, champ: 'assure', raison: `${matches.length} fiches assurés homonymes — rattachement impossible sans vérification humaine` });
      }
    }
    // B. N° SS — copié depuis la fiche assuré liée (source d'autorité).
    if (!d.nSS) {
      const assureLie = d.assure ?? (d.assureId ? null : null);
      const nssAssure = assureLie?.nSS ?? null;
      if (nssAssure && !verrouille) {
        maj.push({ champ: 'nSS', ancien: null, nouveau: nssAssure, preuve: `Fiche assuré liée (id ${assureLie?.id}) portant le N° SS — recopie de la source d'autorité` });
        candidatsNSS.push({ dossierId: d.id, numeroDossier: d.numeroDossier, nSS: nssAssure });
      } else if (assureLie && !nssAssure) {
        humain.push({ dossierId: d.id, numeroDossier: d.numeroDossier, champ: 'nSS', raison: 'Fiche assuré liée sans N° SS — à compléter dans le référentiel' });
      }
    }
    // C. Gestionnaire Accueil — créateur identifiable dans le référentiel ACCUEIL.
    if (!d.gestionnaireAccueilId && d.createur?.nom && !verrouille) {
      const cle = normaliser(d.createur.nom);
      const matches = gestionnairesAccueil.filter(g => normaliser(g.nom) === cle);
      if (matches.length === 1) {
        maj.push({ champ: 'gestionnaireAccueilId', ancien: null, nouveau: matches[0].id, preuve: `Créateur du dossier (${d.createur.nom}) correspond à l'unique gestionnaire ACCUEIL homonyme du référentiel` });
        candidatsAccueil.push({ dossierId: d.id, numeroDossier: d.numeroDossier, createur: d.createur.nom, gestionnaireId: matches[0].id });
      }
    }
    // D. Champs sans source interne → intervention humaine (jamais déduits).
    if (!d.dateSoins) humain.push({ dossierId: d.id, numeroDossier: d.numeroDossier, champ: 'dateSoins', raison: 'Date des soins absente — source : pièces justificatives (hors base)' });
    if (!d.prestataireId && !d.prestataireLegacy) humain.push({ dossierId: d.id, numeroDossier: d.numeroDossier, champ: 'prestataire', raison: 'Prestataire absent — source : pièces/factures (hors base)' });
    if (d.nombrePiecesDeclare && chiffres === 0) humain.push({ dossierId: d.id, numeroDossier: d.numeroDossier, champ: 'justificatifs', raison: `${d.nombrePiecesDeclare} pièce(s) déclarée(s) mais aucun justificatif enregistré — dépôt/scanner nécessaire` });
    if (!d.gestionnaireTechniqueId && ['EN_ANALYSE', 'VALIDE', 'EN_COMPTABILITE', 'TRANSMIS_DCI_COMPTA', 'EN_PAIEMENT'].includes(d.statut)) humain.push({ dossierId: d.id, numeroDossier: d.numeroDossier, champ: 'gestionnaireTechnique', raison: 'Dossier engagé sans gestionnaire technique identifié — affectation humaine requise' });
    if (!d.gestionnaireComptaId && ['EN_COMPTABILITE', 'TRANSMIS_DCI_COMPTA', 'EN_PAIEMENT'].includes(d.statut)) humain.push({ dossierId: d.id, numeroDossier: d.numeroDossier, champ: 'gestionnaireCompta', raison: 'Dossier en comptabilité sans gestionnaire comptabilité identifié — affectation humaine requise' });
  }

  // ─── 3. Dossier cible : photo complète (si trouvé) ─────────────────────────
  const cible = dossiers.find(d => d.numeroDossier === dossierCible);
  const photoCible = cible ? {
    numeroDossier: cible.numeroDossier, statut: cible.statut, beneficiaire: cible.beneficiaire,
    societe: cible.societe?.nom, categorie: cible.categorieDossier, source: cible.source,
    numeroDemande: cible.numeroDemande, nombrePiecesDeclare: cible.nombrePiecesDeclare,
    montantReclame: String(cible.montantReclame ?? ''),
    assure: cible.assure ? `${cible.assure.nom} ${cible.assure.prenom ?? ''}`.trim() : null,
    nSS: cible.nSS, dateSoins: cible.dateSoins, prestataire: cible.prestataireLegacy,
    moyenPaiement: cible.moyenPaiement,
    gestionnaireAccueil: cible.gestionnaireAccueil?.nom ?? null,
    gestionnaireTechnique: cible.gestionnaireTechnique?.nom ?? null,
    gestionnaireCompta: cible.gestionnaireCompta?.nom ?? null,
    createur: cible.createur?.nom ?? null,
    justificatifs: cible.justificatifs.map(j => j.nomFichier),
    planCorrection: plan[cible.id] ?? [],
  } : { absent: true, note: `Dossier ${dossierCible} non trouvé parmi les dossiers incomplets (peut-être déjà complet ou absent de la base)` };

  // ─── 4. Mode corriger : poser UNIQUEMENT les liens prouvés ─────────────────
  let posees = 0;
  if (mode === 'corriger') {
    for (const [dossierId, champs] of Object.entries(plan)) {
      if (!champs.length) continue;
      const dossier = dossiers.find(d => d.id === dossierId)!;
      const dataUpdate: Record<string, string> = {};
      for (const c of champs) dataUpdate[c.champ] = c.nouveau;
      // Backup avant écriture (réversibilité)
      backup[dossierId] = {
        numeroDossier: dossier.numeroDossier, statut: dossier.statut,
        assureId: dossier.assureId, nSS: dossier.nSS,
        gestionnaireAccueilId: dossier.gestionnaireAccueilId,
        historique: dossier.historique,
      };
      await db.$transaction(async (tx) => {
        await tx.dossier.update({ where: { id: dossierId }, data: dataUpdate });
        // nSS : si la preuve vient du candidat assuré posé dans la même
        // transaction, recopier le nSS de cette fiche (même transaction).
        const lienAssure = champs.find(c => c.champ === 'assureId');
        if (lienAssure && !dossier.nSS) {
          const fiche = await tx.assure.findUnique({ where: { id: lienAssure.nouveau }, select: { nSS: true } });
          if (fiche?.nSS) {
            await tx.dossier.update({ where: { id: dossierId }, data: { nSS: fiche.nSS } });
            await tx.historiqueParametre.create({
              data: { entite: 'Dossier', entiteId: dossierId, champ: 'nSS', ancienneValeur: null, nouvelleValeur: fiche.nSS, modifiePar: AUTEUR, action: 'MODIFICATION', niveau: 'STANDARD', module: 'Complétude des dossiers', objet: `Dossier ${dossier.numeroDossier}`, motif: `Recopie depuis la fiche assuré liée (source d'autorité)`, operationId: OPERATION_ID },
            });
          }
        }
        const entrees = parserHistorique(dossier.historique).map(e => validerEntreeHistorique(e));
        entrees.push(validerEntreeHistorique({
          date: new Date().toISOString(), statut: dossier.statut,
          commentaire: `Complétude des dossiers du 16/12/2026 : ${champs.map(c => c.champ).join(', ')} complété(s) depuis des preuves internes (${champs.map(c => c.preuve).join(' ; ')}). Statut inchangé.`,
          auteur: AUTEUR, auteurRole: 'SYSTEME',
        }));
        await tx.dossier.update({ where: { id: dossierId }, data: { historique: serialiserHistorique(entrees) } });
        for (const c of champs) {
          await tx.historiqueParametre.create({
            data: { entite: 'Dossier', entiteId: dossierId, champ: c.champ, ancienneValeur: c.ancien, nouvelleValeur: c.nouveau, modifiePar: AUTEUR, action: 'MODIFICATION', niveau: 'SENSIBLE', module: 'Complétude des dossiers', objet: `Dossier ${dossier.numeroDossier}`, motif: `Correction à la source — preuve : ${c.preuve}`, operationId: OPERATION_ID },
          });
        }
      });
      posees += champs.length;
    }
    if (Object.keys(backup).length) {
      writeFileSync(join(outDir, `backup-avant-completude-${OPERATION_ID}.json`), JSON.stringify(backup, null, 2));
    }
  }

  // ─── 5. Rapport ────────────────────────────────────────────────────────────
  const rapport = {
    genereLe: new Date().toISOString(), operationId: OPERATION_ID, mode,
    dossierCible: dossierCible ? dossierCible : undefined,
    photoDossierCible: photoCible,
    resume: {
      dossiersIncomplets: dossiers.length,
      liensAssureProves: candidatsAssure.length,
      nSSCopiables: candidatsNSS.length,
      gestionnairesAccueilProves: candidatsAccueil.length,
      interventionsHumaines: humain.length,
      correctionsPosees: mode === 'corriger' ? posees : 0,
    },
    candidats: { liensAssure: candidatsAssure, gestionnairesAccueil: candidatsAccueil, nSS: candidatsNSS },
    interventionsHumaines: humain,
  };
  const f = join(outDir, `completude-${mode}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  writeFileSync(f, JSON.stringify(rapport, null, 2));
  console.log(`[completude] rapport : ${f}`);
  console.log(`[completude] résumé : ${JSON.stringify(rapport.resume)}`);
  await db.$disconnect();
}

main().catch((e) => { console.error('[completude] ÉCHEC :', e); process.exit(1); });
