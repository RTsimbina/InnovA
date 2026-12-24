/**
 * seed-limitations-recette.mjs — Données de TEST ciblées pour la validation
 * des 4 limitations (portails externes, plafonds DG, délai RS, mobile).
 * ────────────────────────────────────────────────────────────────────────────
 * ENVIRONNEMENT DE RECETTE UNIQUEMENT. Garde anti-production (garde-base.mjs)
 * + acquittement explicite RECETTE_SEED=OUI exigé.
 *
 * IDEMPOTENT : ré-exécutable sans dupliquer (clés naturelles :
 * numeroDossier, liaison Societe.emailContactPrincipal, étape recherchée par
 * (dossier, service, dateAffectation), facture absente seulement si le
 * dossier n'en a aucune).
 * NON DESTRUCTIF : aucune suppression ; les sociétés de démonstration ne
 * voient que leur champ emailContactPrincipal mis à jour (liaison portail).
 *
 * Crée :
 *   1. Liaisons Entreprise : 5 sociétés de démonstration rattachées aux 5
 *      comptes CONTACT_ENTREPRISE (par emailContactPrincipal) ;
 *   2. Factures prestataires (FactureDossier EN_ATTENTE/VALIDE/REGLEE)
 *      sur les dossiers de chaque prestataire ;
 *   3. Étapes TECHNIQUE de décembre 2026 avec suspensions : aucune, une
 *      fermée, deux fermées, une ouverte, une incohérente, une étape ouverte ;
 *   4. Dossiers DEMO-LIM-* de tension de plafond : consommation ≥ 80 %
 *      (PAYE 3,3 M sur plafond 4 M) et dépassement prévisionnel
 *      (consommé + engagé = 4,8 M > 4 M).
 *
 * Usage : RECETTE_SEED=OUI DATABASE_URL=postgresql://… npx tsx scripts/seed-limitations-recette.mjs
 */
import 'dotenv/config';
import { PrismaClient, Prisma } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { verifierCibleNonProduction } from './garde-base.mjs';

const CONTACTS_ENTREPRISE = [
  'contact.sanlam@sanlam.mg',
  'contact.telma@telma.mg',
  'j.rakotoarison@jirama.mg',
  'contact.airtel@airtel.mg',
  'contact.bni@bni.mg',
];
const EMAILS_PRESTATAIRE = [
  'contact@clinique-saintemarie.mg',
  'facturation@hopital-principal.mg',
];

function refuserCibleInterdite() {
  verifierCibleNonProduction({
    uri: process.env.DATABASE_URL,
    uriProduction: process.env.DATABASE_URL_PRODUCTION,
  });
  if (process.env.RECETTE_SEED !== 'OUI') {
    console.error('❌ Sécurité : ce script modifie la base courante. Confirmez avec RECETTE_SEED=OUI.');
    process.exit(1);
  }
  if (!process.env.DATABASE_URL || !/^postgres(ql)?:\/\//.test(process.env.DATABASE_URL.trim())) {
    console.error('❌ DATABASE_URL PostgreSQL requise (jamais de repli silencieux).');
    process.exit(1);
  }
}

const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });

const J = 86_400_000;
const d = (iso) => new Date(iso);
// Dates FIXES (décembre 2026) — ré-exécutions stables, période courante couverte.
const DEC = (jour, heure = 9, minute = 0) => new Date(Date.UTC(2026, 11, jour, heure, minute));

async function liaisonsEntreprise() {
  const societes = await db.societe.findMany({
    where: { OR: [{ email: { endsWith: '.demo.mg' } }, { emailContactPrincipal: { endsWith: '.demo.mg' } }] },
    orderBy: { nom: 'asc' },
    select: { id: true, nom: true, emailContactPrincipal: true, _count: { select: { dossiers: true } } },
  });
  const riches = societes.sort((a, b) => b._count.dossiers - a._count.dossiers);
  let i = 0;
  for (const email of CONTACTS_ENTREPRISE) {
    const s = riches[i++];
    if (!s) { console.log(`  ⚠️ pas assez de sociétés démo pour ${email}`); continue; }
    await db.societe.update({ where: { id: s.id }, data: { emailContactPrincipal: email } });
    console.log(`  ✅ liaison entreprise : ${email} → ${s.nom} (${s._count.dossiers} dossiers)`);
  }
}

async function facturesPrestataires() {
  for (const email of EMAILS_PRESTATAIRE) {
    const p = await db.prestataire.findFirst({ where: { email }, select: { id: true, nom: true } });
    if (!p) { console.log(`  ⚠️ prestataire absent : ${email}`); continue; }
    const dossiers = await db.dossier.findMany({
      where: { prestataireId: p.id },
      orderBy: { numeroDossier: 'asc' },
      select: { id: true, numeroDossier: true, montantReclame: true, statut: true },
    });
    let n = 0;
    for (const dos of dossiers) {
      const deja = await db.factureDossier.findFirst({ where: { dossierId: dos.id } });
      if (deja) continue;
      // Statut de facture cohérent avec le dossier : PAYE → REGLEE,
      // circuit terminé (VALIDE/REJETE) → VALIDE, en cours → EN_ATTENTE.
      const statut = dos.statut === 'PAYE' ? 'REGLEE' : (['VALIDE', 'REJETE'].includes(dos.statut) ? 'VALIDE' : 'EN_ATTENTE');
      await db.factureDossier.create({
        data: {
          dossierId: dos.id,
          numeroFacture: `FACT-LIM-${dos.numeroDossier.replace(/[^A-Z0-9-]/gi, '')}`,
          montant: dos.montantReclame,
          statut,
          commentaire: 'Jeu de test limitations — créé par seed-limitations-recette.mjs',
        },
      });
      n++;
    }
    console.log(`  ✅ factures ${p.nom} : ${n} créée(s) sur ${dossiers.length} dossier(s)`);
  }
}

/** Étapes TECHNIQUE de décembre 2026 avec suspensions — 6 cas imposés. */
async function etapesSuspensions() {
  const dossiers = await db.dossier.findMany({
    where: {
      statut: { in: ['VALIDE', 'RETOURNE_GESTIONNAIRE'] },
      societe: { emailContactPrincipal: { in: CONTACTS_ENTREPRISE } },
    },
    orderBy: { numeroDossier: 'asc' },
    take: 12,
    select: { id: true, numeroDossier: true },
  });
  if (dossiers.length < 6) { console.log(`  ⚠️ seulement ${dossiers.length} dossiers éligibles (6 requis)`); }
  const cas = [
    { nom: 'A — aucune suspension', aff: DEC(2), fin: DEC(5), suspensions: [] },
    { nom: 'B — une suspension fermée (1,5 j)', aff: DEC(4), fin: DEC(11), suspensions: [{ motif: 'Attente de pièces complémentaires', suspenduA: DEC(7), reprisA: DEC(8, 12) }] },
    { nom: 'C — deux suspensions fermées (2 j)', aff: DEC(6), fin: DEC(14), suspensions: [
      { motif: 'Attente de la facture détaillée du prestataire', suspenduA: DEC(8), reprisA: DEC(9) },
      { motif: 'Validation externe requise', suspenduA: DEC(11), reprisA: DEC(12) },
    ] },
    { nom: 'D — suspension ouverte (reprisA null)', aff: DEC(12), fin: DEC(17), suspensions: [{ motif: 'Attente de pièces complémentaires', suspenduA: DEC(14), reprisA: null }] },
    { nom: 'E — suspension incohérente (suspenduA > reprisA)', aff: DEC(10), fin: DEC(13), suspensions: [{ motif: 'Jeu de test — événement incohérent', suspenduA: DEC(16), reprisA: DEC(14) }] },
    { nom: 'F — étape encore ouverte (dateFin null)', aff: DEC(18), fin: null, suspensions: [{ motif: 'Attente de pièces complémentaires', suspenduA: DEC(20), reprisA: DEC(21) }] },
  ];
  for (let i = 0; i < cas.length && i < dossiers.length; i++) {
    const dos = dossiers[i];
    const c = cas[i];
    const deja = await db.etapeTraitement.findFirst({
      where: { dossierId: dos.id, service: 'TECHNIQUE', dateAffectation: c.aff },
    });
    if (deja) { console.log(`  ⏭️ ${c.nom} — déjà présent (${dos.numeroDossier})`); continue; }
    const etape = await db.etapeTraitement.create({
      data: {
        dossierId: dos.id, service: 'TECHNIQUE', type: 'TRAVAIL', source: 'MANUEL',
        statutAvant: 'EN_ANALYSE', statutApres: c.fin ? 'VALIDE' : 'EN_ANALYSE',
        dateAffectation: c.aff, dateDebut: c.aff, dateFin: c.fin,
        motifReaffectation: 'Jeu de test limitations (seed-limitations-recette.mjs)',
        suspensions: { create: c.suspensions },
      },
    });
    console.log(`  ✅ ${c.nom} → étape ${etape.id.slice(-6)} sur ${dos.numeroDossier}`);
  }
}

/** Dossiers de tension de plafond (limitation B) — société à plafond dédié 4 M. */
async function dossiersTension() {
  const assure = await db.assure.findFirst({
    where: { email: 'portail.sanlam@innova.mg' },
    include: { societe: { select: { id: true, nom: true, plafondIndividuelAnnuel: true } } },
  });
  if (!assure) { console.log('  ⚠️ assuré portail.sanlam absent — tension non créée'); return; }
  const plafond = assure.societe?.plafondIndividuelAnnuel ? Number(assure.societe.plafondIndividuelAnnuel) : 3_500_000;
  const prestataire = await db.prestataire.findFirst({ where: { email: EMAILS_PRESTATAIRE[0] }, select: { id: true } });
  const exemplaire = await db.dossier.findFirst({ where: { statut: 'PAYE' }, select: { typeDossier: true, categorieDossier: true, moyenPaiement: true } });
  const consomme = Math.round(plafond * 0.825);        // 82,5 % → ≥ 80 %
  const engage = Math.round(plafond * 0.375);          // consommé + engagé = 120 % > 100 %
  const base = {
    societeId: assure.societeId,
    beneficiaire: `${assure.nom}${assure.prenom ? ' ' + assure.prenom : ''}`,
    assureId: assure.id,
    prestataireId: prestataire?.id ?? null,
    typeDossier: exemplaire?.typeDossier ?? 'CONSULTATION',
    categorieDossier: exemplaire?.categorieDossier ?? null,
    moyenPaiement: exemplaire?.moyenPaiement ?? null,
    dateReception: DEC(1),
    dateSoins: DEC(1),
  };
  const d1 = await db.dossier.upsert({
    where: { numeroDossier: 'DEMO-LIM-2026-00001' },
    create: { ...base, numeroDossier: 'DEMO-LIM-2026-00001', statut: 'PAYE',
      montantReclame: new Prisma.Decimal(consomme + 200_000), montantValide: new Prisma.Decimal(consomme),
      montantPaye: new Prisma.Decimal(consomme), datePaiement: DEC(10), referencePaiement: 'PAI-LIM-0001',
      observations: 'Jeu de test limitations — consommation réelle ≥ 80 % du plafond',
      dateTraitementTechnique: DEC(5), dateReceptionDecompte: DEC(6) },
    update: {},
  });
  const d2 = await db.dossier.upsert({
    where: { numeroDossier: 'DEMO-LIM-2026-00002' },
    create: { ...base, numeroDossier: 'DEMO-LIM-2026-00002', statut: 'VALIDE',
      montantReclame: new Prisma.Decimal(engage + 100_000), montantValide: new Prisma.Decimal(engage),
      observations: 'Jeu de test limitations — engagé provoquant un dépassement prévisionnel',
      dateTraitementTechnique: DEC(9) },
    update: {},
  });
  console.log(`  ✅ tension : ${d1.numeroDossier} PAYE ${consomme.toLocaleString('fr-FR')} Ar + engagé ${engage.toLocaleString('fr-FR')} Ar sur plafond ${plafond.toLocaleString('fr-FR')} Ar (${assure.societe?.nom}) — prévision ${Math.round(((consomme + engage) / plafond) * 100)} %`);
}

async function main() {
  refuserCibleInterdite();
  console.log('── 1. Liaisons CONTACT_ENTREPRISE → sociétés démo ──');
  await liaisonsEntreprise();
  console.log('── 2. Factures prestataires ──');
  await facturesPrestataires();
  console.log('── 3. Étapes TECHNIQUE + suspensions (6 cas) ──');
  await etapesSuspensions();
  console.log('── 4. Dossiers de tension plafond (BIZ-2 / A-05) ──');
  await dossiersTension();
  console.log('Terminé.');
  await db.$disconnect();
}

main().catch(async (e) => {
  console.error('❌', e);
  await db.$disconnect();
  process.exit(1);
});
