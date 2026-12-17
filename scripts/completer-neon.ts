/**
 * completer-neon.ts — Correction contrôlée de la complétude (écriture directe Neon).
 * ────────────────────────────────────────────────────────────────────────────
 * Pose UNIQUEMENT les champs justifiés par une preuve interne, avec les mêmes
 * gardes que le mandat (§4) : jamais de valeur inventée, jamais d'écrasement
 * d'un champ non vide, jamais de dossier PAYE/REJETE modifié, backup JSON
 * avant écriture, journal HistoriqueParametre + historique du dossier
 * append-only, opération identifiée et réversible.
 *
 * Catégories de correction (preuve exigée) :
 *   C1 gestionnaireXxxId ← EtapeTraitement du même service portant un
 *      gestionnaireId non null (dernière étape, gestionnaire du même service) ;
 *   C2 gestionnaireXxxId ← utilisateur responsable de l'étape dont le nom
 *      correspond EXACTEMENT et UNIQUEMENT à un Gestionnaire du même service ;
 *   C3 beneficiaire ← retrait du suffixe de démo exact « — circuit RECU 2026 » ;
 *   C4 fiche Assure créée depuis le bénéficiaire nettoyé du dossier, UNIQUEMENT
 *      si le nom est prouvé absent du référentiel (zéro doublon) — le nom vient
 *      du dossier lui-même, le N° SS reste vide (aucune source) ;
 *   C5 nSS ← fiche assuré liée (source d'autorité) si le dossier n'en a pas.
 *
 * Modes : --mode=dry (liste les changements) | --mode=appliquer (exécute).
 */
import { db } from '../src/lib/db';
import { parserHistorique, serialiserHistorique, validerEntreeHistorique } from '../src/lib/historique-dossier';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const mode = args.find(a => a.startsWith('--mode='))?.split('=')[1] ?? 'dry';
if (!['dry', 'appliquer'].includes(mode)) { console.error('mode inconnu'); process.exit(2); }

const OPERATION_ID = `completer-neon-${new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14)}`;
const AUTEUR = 'Complétude des dossiers (script contrôlé 17/12/2026)';
const OUT = process.env.OUT_DIR ?? '/home/z/my-project/download/rapport-completude-dossiers';
const VERROUILLES = new Set(['PAYE', 'REJETE']);
const SUFFIXE_DEMO = '— circuit RECU 2026';

function normaliser(v: string): string {
  return `${v}`.replace(/\s+/g, ' ').trim()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

interface Changement { dossierId: string; numeroDossier: string; champ: string; ancien: string | null; nouveau: string; preuve: string; type: 'update' | 'fiche' }

async function main() {
  console.log(`=== COMPLÉTUDE NEON — mode=${mode} opération=${OPERATION_ID} ===`);

  const [gestionnaires, utilisateurs] = await Promise.all([
    db.gestionnaire.findMany({ select: { id: true, nom: true, service: true } }),
    db.utilisateur.findMany({ select: { id: true, nom: true } }),
  ]);
  const parNomGest = new Map<string, typeof gestionnaires>();
  for (const g of gestionnaires) {
    const cle = normaliser(g.nom);
    (parNomGest.get(cle) ?? parNomGest.set(cle, []).get(cle)!).push(g);
  }

  const dossiers = await db.dossier.findMany({
    where: {
      OR: [
        { assureId: null }, { nSS: null },
        { gestionnaireAccueilId: null }, { gestionnaireTechniqueId: null }, { gestionnaireComptaId: null },
        { beneficiaire: { contains: '—' } },
      ],
    },
    include: {
      assure: { select: { id: true, nom: true, prenom: true, nSS: true } },
      etapesKpi: { orderBy: { dateAffectation: 'asc' } },
    },
  });
  console.log(`dossiers candidats: ${dossiers.length}`);

  const plan = new Map<string, { numeroDossier: string; changements: Changement[]; dataUpdate: Record<string, string>; ficheAssure?: { nom: string }; societeId?: string; historiqueActuel: string }>();
  const nomsUsers = new Map(utilisateurs.map(u => [u.id, u.nom]));

  for (const d of dossiers) {
    if (VERROUILLES.has(d.statut)) continue;
    const p = plan.get(d.id) ?? { numeroDossier: d.numeroDossier, changements: [], dataUpdate: {}, societeId: d.societeId, historiqueActuel: d.historique };

    // C1 — gestionnaire depuis les étapes (dernier gestionnaire non null par service)
    for (const [service, champ] of [['ACCUEIL', 'gestionnaireAccueilId'], ['TECHNIQUE', 'gestionnaireTechniqueId'], ['COMPTABILITE', 'gestionnaireComptaId']] as const) {
      if (d[champ]) continue;
      const etapesGest = d.etapesKpi.filter(e => e.service === service && e.gestionnaireId);
      const e = etapesGest[etapesGest.length - 1];
      if (!e) continue;
      const gest = gestionnaires.find(g => g.id === e.gestionnaireId);
      if (!gest || gest.service !== service) continue;
      if (p.dataUpdate[champ]) continue;
      p.dataUpdate[champ] = gest.id;
      p.changements.push({ dossierId: d.id, numeroDossier: d.numeroDossier, champ, ancien: null, nouveau: gest.id, preuve: `Étape ${service} du ${e.dateAffectation.toISOString().slice(0, 10)} : gestionnaire « ${gest.nom} » affecté (journal des étapes de traitement)`, type: 'update' });
    }
    // C2 — utilisateur responsable de l'étape → Gestionnaire homonyme exact du même service
    for (const [service, champ] of [['ACCUEIL', 'gestionnaireAccueilId'], ['TECHNIQUE', 'gestionnaireTechniqueId'], ['COMPTABILITE', 'gestionnaireComptaId']] as const) {
      if (d[champ] || p.dataUpdate[champ]) continue;
      const etapesUser = d.etapesKpi.filter(e => e.service === service && e.userId);
      const e = etapesUser[etapesUser.length - 1];
      if (!e) continue;
      const nomUser = nomsUsers.get(e.userId!);
      if (!nomUser) continue;
      const matches = parNomGest.get(normaliser(nomUser)) ?? [];
      const gest = matches.length === 1 && matches[0].service === service ? matches[0] : null;
      if (!gest) continue;
      p.dataUpdate[champ] = gest.id;
      p.changements.push({ dossierId: d.id, numeroDossier: d.numeroDossier, champ, ancien: null, nouveau: gest.id, preuve: `Responsable de l'étape ${service} (${e.dateAffectation.toISOString().slice(0, 10)}) : utilisateur « ${nomUser} » — correspondance exacte unique avec le gestionnaire « ${gest.nom} » (${service}) du référentiel`, type: 'update' });
    }
    // C3 — suffixe de démo dans le bénéficiaire
    if (d.beneficiaire?.endsWith(SUFFIXE_DEMO)) {
      const nomNettoye = d.beneficiaire.slice(0, -SUFFIXE_DEMO.length).trim();
      p.dataUpdate['beneficiaire'] = nomNettoye;
      p.changements.push({ dossierId: d.id, numeroDossier: d.numeroDossier, champ: 'beneficiaire', ancien: d.beneficiaire, nouveau: nomNettoye, preuve: `Retrait du suffixe de démonstration exact « ${SUFFIXE_DEMO} » — commentaire de saisie, pas une identité`, type: 'update' });
    }
    // C4 — fiche assuré créée depuis le bénéficiaire (nom du dossier lui-même).
    // Garde stricte : UNIQUEMENT les dossiers de remboursement d'assuré (flux
    // TP : le « bénéficiaire » est une entité, jamais une personne à créer dans
    // le référentiel des assurés) et avec un nom COMPLET (pas d'initiale type
    // « Jean R. » — identité trop ambiguë, risque de doublon futur).
    const nomC4 = d.beneficiaire ? (d.beneficiaire.includes('—') ? d.beneficiaire.split('—')[0].trim() : d.beneficiaire) : null;
    const estFluxTP = d.categorieDossier === 'REGLEMENT_PRESTATAIRE';
    const initialeFinale = nomC4 ? /\b[a-zA-ZÀ-ÿ]{1,2}\.\s*$/.test(nomC4) : false;
    if (!d.assureId && nomC4 && !estFluxTP && !initialeFinale) {
      const nom = nomC4;
      const dejaPrevu = [...plan.values()].some(x => x.ficheAssure?.nom === nom);
      if (!dejaPrevu) {
        const doublons = await db.assure.count({ where: { nom: nom } });
        if (doublons === 0) {
          p.ficheAssure = { nom };
          p.changements.push({ dossierId: d.id, numeroDossier: d.numeroDossier, champ: 'assureId', ancien: null, nouveau: '(nouvelle fiche)', preuve: `Fiche assuré « ${nom} » créée depuis le bénéficiaire saisi du dossier (société : celle du dossier ; pré-existence dans le référentiel vérifiée : 0 doublon) — N° SS non renseigné (aucune source)`, type: 'fiche' });
        }
      }
    }
    // C5 — N° SS depuis la fiche liée (si elle existe déjà en base)
    if (!d.nSS && d.assure?.nSS) {
      p.dataUpdate['nSS'] = d.assure.nSS;
      p.changements.push({ dossierId: d.id, numeroDossier: d.numeroDossier, champ: 'nSS', ancien: null, nouveau: d.assure.nSS, preuve: `Recopie du N° SS de la fiche assuré liée (source d'autorité)`, type: 'update' });
    }

    if (p.changements.length) plan.set(d.id, p);
  }

  // ── Affichage du plan ──
  for (const [id, p] of plan) {
    console.log(`\n${p.numeroDossier} (${id}) :`);
    for (const c of p.changements) console.log(`  • ${c.champ}: ${JSON.stringify(c.ancien)} → ${JSON.stringify(c.nouveau)}\n    preuve: ${c.preuve}`);
  }
  console.log(`\nTOTAL : ${[...plan.values()].reduce((s, p) => s + p.changements.length, 0)} changement(s) sur ${plan.size} dossier(s)`);

  if (mode === 'dry') {
    writeFileSync(join(OUT, `plan-completion-${new Date().toISOString().replace(/[:.]/g, '-')}.json`), JSON.stringify({ operationId: OPERATION_ID, plan: [...plan.values()] }, null, 2));
    console.log('mode dry — rien écrit');
    await db.$disconnect();
    return;
  }

  // ── Exécution : backup puis écriture ──
  const ids = [...plan.keys()];
  const rows = await db.dossier.findMany({
    where: { id: { in: ids } },
    select: { id: true, numeroDossier: true, statut: true, beneficiaire: true, assureId: true, nSS: true, gestionnaireAccueilId: true, gestionnaireTechniqueId: true, gestionnaireComptaId: true, historique: true },
  });
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, `backup-avant-completion-${OPERATION_ID}.json`), JSON.stringify(rows, null, 2));

  let posees = 0, fiches = 0;
  for (const [id, p] of plan) {
    await db.$transaction(async (tx) => {
      if (p.ficheAssure) {
        const fiche = await tx.assure.create({ data: { nom: p.ficheAssure.nom, societeId: p.societeId } });
        p.dataUpdate['assureId'] = fiche.id;
        await tx.historiqueParametre.create({
          data: { entite: 'Assure', entiteId: fiche.id, champ: 'creation', ancienneValeur: null, nouvelleValeur: p.ficheAssure.nom, modifiePar: AUTEUR, action: 'CREATION', niveau: 'SENSIBLE', module: 'Complétude des dossiers', objet: `Dossier ${p.numeroDossier}`, motif: `Fiche créée depuis le bénéficiaire saisi du dossier (rattachement) — preuve : ${p.changements.find(c => c.champ === 'assureId')?.preuve}`, operationId: OPERATION_ID },
        });
        fiches++;
      }
      await tx.dossier.update({ where: { id }, data: p.dataUpdate });
      for (const c of p.changements) {
        if (c.type === 'fiche') continue;
        await tx.historiqueParametre.create({
          data: { entite: 'Dossier', entiteId: id, champ: c.champ, ancienneValeur: c.ancien, nouvelleValeur: c.nouveau, modifiePar: AUTEUR, action: 'MODIFICATION', niveau: 'SENSIBLE', module: 'Complétude des dossiers', objet: `Dossier ${p.numeroDossier}`, motif: `Correction à la source — preuve : ${c.preuve}`, operationId: OPERATION_ID },
        });
        posees++;
      }
      const entrees = parserHistorique(p.historiqueActuel).map(e => validerEntreeHistorique(e));
      entrees.push(validerEntreeHistorique({
        date: new Date().toISOString(), statut: rows.find(r => r.id === id)?.statut ?? '',
        commentaire: `Complétude des dossiers du 17/12/2026 : ${p.changements.map(c => c.champ).join(', ')} complété(s) depuis des preuves internes. Détail : ${p.changements.map(c => c.preuve).join(' ; ')}.`,
        auteur: AUTEUR, auteurRole: 'SYSTEME',
      }));
      await tx.dossier.update({ where: { id }, data: { historique: serialiserHistorique(entrees) } });
    });
  }

  const rapport = { operationId: OPERATION_ID, mode, dossiersTouches: plan.size, changementsPosees: posees, fichesAssureCreees: fiches, plan: [...plan.values()] };
  writeFileSync(join(OUT, `completion-apply-${new Date().toISOString().replace(/[:.]/g, '-')}.json`), JSON.stringify(rapport, null, 2));
  console.log(`\nAPPLIQUÉ : ${posees} changement(s), ${fiches} fiche(s) assurés créée(s), backup + journal écrits.`);
  await db.$disconnect();
}

main().catch((e) => { console.error('ECHEC :', String(e).slice(0, 1200)); process.exit(1); });
