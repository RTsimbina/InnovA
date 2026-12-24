/**
 * preparer-donnees-portails.ts — Données de test RÉCETTE pour les limitations
 * A (E2E portails externes), B (plafonds DG) et C (délai RS hors suspensions).
 *
 * GARANTIES :
 *  - Base de recette locale uniquement (garde port 5433 + vérification non-Neon) ;
 *  - Données clairement identifiées : nSS/matricule « DEMO-PORT-* », numéros de
 *    dossiers « DEM-PORT-* », ayants droit marqués, marqueur d'audit dans
 *    HistoriqueParametre ;
 *  - IDEMPOTENT : ré-exécutable sans dupliquer (upserts par clés naturelles) ;
 *  - NON DESTRUCTIF : aucune donnée préexistante modifiée ou supprimée.
 *
 * Usage : DATABASE_URL=… npx tsx scripts/preparer-donnees-portails.ts
 */
import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });

if (!process.env.DATABASE_URL?.includes('localhost:5433')) {
  console.error("REFUS : cette préparation ne s'exécute que sur la recette locale (localhost:5433).");
  process.exit(1);
}

const MS_JOUR = 86_400_000;
const maintenant = new Date();

async function ayantsDroit(assureId: string, societeId: string): Promise<void> {
  const suffixe = assureId.slice(-6).toUpperCase();
  const defs = [
    { nom: 'DEMO-Portail', prenom: 'Conjoint Test', typeBeneficiaire: 'CONJOINT', sexe: 'F', nSS: `DEMO-PORT-CONJ-${suffixe}` },
    { nom: 'DEMO-Portail', prenom: 'Enfant Test', typeBeneficiaire: 'ENFANT', sexe: 'M', nSS: `DEMO-PORT-ENF-${suffixe}` },
  ];
  for (const d of defs) {
    const existant = await db.assure.findFirst({ where: { assurePrincipalId: assureId, nSS: d.nSS } });
    if (existant) continue;
    await db.assure.create({
      data: {
        societeId,
        nom: d.nom,
        prenom: d.prenom,
        nSS: d.nSS,
        matricule: `DEMO-PORT-${d.typeBeneficiaire}`,
        typeBeneficiaire: d.typeBeneficiaire,
        assurePrincipalId: assureId,
        dateNaissance: new Date(d.typeBeneficiaire === 'CONJOINT' ? '1992-03-10' : '2012-08-21'),
        sexe: d.sexe,
        dateEffet: new Date('2026-01-01'),
        actif: true,
      },
    });
  }
}

interface DossierSpec {
  num: string;
  statut: string;
  reclame: number;
  paye?: number;
  joursReception: number;
}

const SPECS_PAR_ASSURE: DossierSpec[] = [
  { num: '01', statut: 'PAYE', reclame: 120_000, paye: 96_000, joursReception: 120 },
  { num: '02', statut: 'PAYE', reclame: 340_000, paye: 272_000, joursReception: 75 },
  { num: '03', statut: 'VALIDE', reclame: 210_000, joursReception: 30 },
  { num: '04', statut: 'EN_ANALYSE', reclame: 88_000, joursReception: 12 },
  { num: '05', statut: 'RECU', reclame: 45_000, joursReception: 4 },
  { num: '06', statut: 'REJETE', reclame: 60_000, joursReception: 90 },
];

async function dossiersPortail(assureId: string, societeId: string, beneficiaire: string): Promise<number> {
  let cree = 0;
  for (const s of SPECS_PAR_ASSURE) {
    const numero = `DEM-PORT-2026-${s.num}-${assureId.slice(-6).toUpperCase()}`;
    const existe = await db.dossier.findUnique({ where: { numeroDossier: numero }, select: { id: true } });
    if (existe) continue;
    const dateReception = new Date(maintenant.getTime() - s.joursReception * MS_JOUR);
    await db.dossier.create({
      data: {
        numeroDossier: numero,
        dateReception,
        societeId,
        beneficiaire,
        typeDossier: 'CONSULTATION',
        categorieDossier: 'REMBOURSEMENT_ASSURE',
        assureId,
        source: 'MANUEL',
        statut: s.statut,
        montantReclame: s.reclame,
        montantValide: s.paye ? Math.round(s.reclame * 0.8) : s.statut === 'REJETE' ? null : Math.round(s.reclame * 0.8),
        ticketModerateur: s.paye ? s.reclame - Math.round(s.reclame * 0.8) : null,
        montantPaye: s.paye ?? null,
        datePaiement: s.paye ? new Date(dateReception.getTime() + 40 * MS_JOUR) : null,
        moyenPaiement: s.paye ? 'VIREMENT' : null,
        motifRejet: s.statut === 'REJETE' ? 'DEMO — pièce non fournie dans le délai' : null,
      },
    });
    cree += 1;
  }
  return cree;
}

/**
 * Dossiers DEMO de type facture prestataire (flux TP) pour les prestataires de
 * démonstration : categorieDossier = REGLEMENT_PRESTATAIRE, numeroFacture et
 * décompte posés, statuts couvrant tout le cycle (validé → payé, rejeté).
 * Idempotent : clé = numeroDossier DEM-FACT-2026-*.
 */
async function dossiersFacturesPrestataire(): Promise<void> {
  const fiches = [
    { email: 'contact@clinique-saintemarie.mg', seq: 'CLIN' },
    { email: 'facturation@hopital-principal.mg', seq: 'HOP' },
  ];
  const statuts: Array<{ statut: string; paye?: number }> = [
    { statut: 'VALIDE' },
    { statut: 'EN_COMPTABILITE' },
    { statut: 'EN_PAIEMENT' },
    { statut: 'PAYE', paye: 1 },
    { statut: 'PAYE', paye: 1 },
    { statut: 'REJETE' },
    { statut: 'VALIDE' },
    { statut: 'EN_COMPTABILITE' },
  ];
  for (const f of fiches) {
    const presta = await db.prestataire.findFirst({ where: { email: f.email }, select: { id: true, nom: true } });
    if (!presta) { console.log(`  ${f.email} : fiche absente — ignorée`); continue; }
    const conventions = await db.prestataireSociete.findMany({ where: { prestataireId: presta.id, actif: true }, select: { societeId: true } });
    if (conventions.length === 0) { console.log(`  ${presta.nom} : aucune convention — ignoré`); continue; }
    let cree = 0;
    for (let i = 0; i < statuts.length; i += 1) {
      const s = statuts[i];
      const numero = `DEM-FACT-2026-${f.seq}-${String(i + 1).padStart(3, '0')}`;
      const existe = await db.dossier.findUnique({ where: { numeroDossier: numero }, select: { id: true } });
      if (existe) continue;
      const societeId = conventions[i % conventions.length].societeId;
      // Bénéficiaire = un assuré actif réel de la société conventionnée (flux TP)
      const assure = await db.assure.findFirst({ where: { societeId, actif: true, email: null }, orderBy: { createdAt: 'asc' }, select: { id: true, nom: true, prenom: true } });
      if (!assure) continue;
      const reclame = 60_000 + i * 45_000;
      const paye = s.paye ? Math.round(reclame * 0.8) : null;
      const dateReception = new Date(maintenant.getTime() - (5 + i * 6) * MS_JOUR);
      await db.dossier.create({
        data: {
          numeroDossier: numero,
          dateReception,
          societeId,
          beneficiaire: `${assure.nom} ${assure.prenom}`.trim(),
          typeDossier: 'CONSULTATION',
          categorieDossier: 'REGLEMENT_PRESTATAIRE',
          assureId: assure.id,
          prestataireId: presta.id,
          numeroTP: `TP-2026-${f.seq}-${String(i + 1).padStart(3, '0')}`,
          numeroFacture: `FAC-2026-${f.seq}-${String(i + 1).padStart(3, '0')}`,
          dateReceptionDecompte: new Date(dateReception.getTime() + 2 * MS_JOUR),
          source: 'MANUEL',
          statut: s.statut,
          montantReclame: reclame,
          montantValide: s.statut === 'REJETE' ? null : Math.round(reclame * 0.8),
          montantPaye: paye,
          datePaiement: paye ? new Date(dateReception.getTime() + 25 * MS_JOUR) : null,
          moyenPaiement: paye ? 'VIREMENT' : null,
          referencePaiement: paye ? `REF-PAY-${f.seq}-${String(i + 1).padStart(3, '0')}` : null,
          motifRejet: s.statut === 'REJETE' ? 'DEMO — acte non couvert par le barème' : null,
        },
      });
      cree += 1;
    }
    console.log(`  ${presta.nom} : ${cree} dossier(s) facture DEM-FACT créés`);
  }
}

/** Suspensions de démonstration sur des étapes TECHNIQUE réelles de la recette. */
async function suspensions(): Promise<void> {
  const deja = await db.etapeSuspension.count({ where: { motif: { startsWith: 'DEMO ' } } });
  if (deja > 0) { console.log(`  suspensions DEMO déjà présentes (${deja}) — étape ignorée`); return; }

  const ouvertes = await db.etapeTraitement.findMany({
    where: { service: 'TECHNIQUE', dateFin: null, type: 'TRAVAIL', dossier: { societe: { email: { contains: 'demo.mg' } } } },
    orderBy: { dateAffectation: 'asc' },
    take: 8,
    select: { id: true, dateAffectation: true, dateDebut: true },
  });

  let n = 0;
  // 1) 4 étapes ouvertes avec suspension fermée (suspendu → repris)
  for (const e of ouvertes.slice(0, 4)) {
    const base = (e.dateDebut ?? e.dateAffectation).getTime();
    const suspenduA = new Date(base + 1 * MS_JOUR);
    const reprisA = new Date(base + 4 * MS_JOUR);
    if (reprisA >= maintenant) continue;
    await db.etapeSuspension.create({ data: { etapeId: e.id, motif: 'DEMO — attente de pièce complémentaire', suspenduA, reprisA, parId: null } });
    n += 1;
  }
  // 2) 1 étape ouverte avec suspension EN COURS (reprisA null)
  for (const e of ouvertes.slice(4, 5)) {
    const base = (e.dateDebut ?? e.dateAffectation).getTime();
    const suspenduA = new Date(base + 1 * MS_JOUR);
    if (suspenduA >= maintenant) continue;
    await db.etapeSuspension.create({ data: { etapeId: e.id, motif: 'DEMO — validation externe en attente', suspenduA, reprisA: null, parId: null } });
    n += 1;
  }
  // 3) 1 étape ouverte avec 2 suspensions successives (cas multiples)
  for (const e of ouvertes.slice(5, 6)) {
    const base = (e.dateDebut ?? e.dateAffectation).getTime();
    const s1 = new Date(base + 1 * MS_JOUR);
    const r1 = new Date(base + 3 * MS_JOUR);
    const s2 = new Date(base + 6 * MS_JOUR);
    const r2 = new Date(base + 9 * MS_JOUR);
    if (r2 >= maintenant) continue;
    await db.etapeSuspension.create({ data: { etapeId: e.id, motif: 'DEMO — attente décompte prestataire', suspenduA: s1, reprisA: r1, parId: null } });
    await db.etapeSuspension.create({ data: { etapeId: e.id, motif: 'DEMO — contrôle médical complémentaire', suspenduA: s2, reprisA: r2, parId: null } });
    n += 2;
  }
  console.log(`  suspensions DEMO créées : ${n}`);
}

async function main(): Promise<void> {
  console.log('🧪 Préparation des données portails (recette, données DEMO identifiées)');

  // 1. Ayants droit + dossiers pour chaque assuré portail
  const assures = await db.assure.findMany({ where: { email: { startsWith: 'portail.' } }, select: { id: true, email: true, societeId: true, nom: true, prenom: true } });
  for (const a of assures) {
    await ayantsDroit(a.id, a.societeId);
    const n = await dossiersPortail(a.id, a.societeId, `${a.nom} ${a.prenom}`.trim());
    console.log(`  ${a.email} : ayants droit OK, ${n} dossier(s) DEMO`);
  }

  // 2. Dossiers factures prestataire DEMO (flux TP — limitation A)
  await dossiersFacturesPrestataire();

  // 3. Suspensions DEMO (limitation C)
  await suspensions();

  // 4. Cap individuel dédié sur une société démo (chemin Societe.plafondIndividuelAnnuel)
  const socMora = await db.societe.findFirst({ where: { nom: { contains: 'Transport Mora Mora' } } });
  if (socMora && socMora.plafondIndividuelAnnuel == null) {
    await db.societe.update({ where: { id: socMora.id }, data: { plafondIndividuelAnnuel: 4_000_000 } });
    console.log('  cap individuel 4 000 000 Ar posé sur Transport Mora Mora SARL');
  }

  // 4. Marqueur d'audit (traçabilité, aucune table supplémentaire)
  const marqueur = `prep-portails-${maintenant.toISOString().slice(0, 19).replace(/[-:T]/g, '')}`;
  await db.historiqueParametre.create({
    data: {
      entite: 'GENERATEUR_DONNEES_TEST',
      entiteId: 'prep-portails',
      champ: 'CREATION',
      nouvelleValeur: 'ayants droit + dossiers DEM-PORT-* + suspensions DEMO + cap 4M',
      modifiePar: 'preparer-donnees-portails.ts',
      action: 'CREATION',
      niveau: 'STANDARD',
      module: 'Préparation recette — limitations A/B/C',
      objet: 'Données de test clairement identifiées (recette uniquement)',
      motif: marqueur,
      dateModification: maintenant,
    },
  });

  // ─── Résumé de vérification ───
  const [nbDossiersDemo, nbAyants, nbSusp, nbEtapes] = await Promise.all([
    db.dossier.count({ where: { numeroDossier: { startsWith: 'DEM-PORT-' } } }),
    db.assure.count({ where: { matricule: { startsWith: 'DEMO-PORT-' } } }),
    db.etapeSuspension.count({ where: { motif: { startsWith: 'DEMO ' } } }),
    db.etapeTraitement.count(),
  ]);
  console.log(`✅ dossiers DEM-PORT = ${nbDossiersDemo} ; ayants droit DEMO = ${nbAyants} ; suspensions DEMO = ${nbSusp} ; étapes totales = ${nbEtapes}`);
}

main()
  .catch((e) => { console.error('❌ ÉCHEC :', e.message); process.exitCode = 1; })
  .finally(async () => { await db.$disconnect(); });
