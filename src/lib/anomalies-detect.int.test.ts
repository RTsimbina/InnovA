/**
 * Tests d'intégration du SUIVI DES ANOMALIES sur VRAIE base PostgreSQL (recette).
 * Sans DATABASE_URL, la suite est SAUTÉE (skipIf).
 *
 *   DATABASE_URL=postgresql://… npx vitest run src/lib/anomalies-detect.int.test.ts
 *
 * Ce que ça vérifie (audit 16/12/2026 — plan de correction) :
 *   1. La détection SQL renvoie le BON type d'anomalie pour chaque situation
 *      réelle (fixtues synthétiques dédiées) — et NE détecte PAS les dossiers
 *      sains (bénéficiaire concordant, rapprochement confirmé, gestionnaire
 *      technique identifié) ;
 *   2. L'insertion idempotente (createMany skipDuplicates) ne crée JAMAIS de
 *      doublon (contrainte unique dossierId+type) — le rescan ne réinitialise
 *      jamais une anomalie déjà travaillée ;
 *   3. Le journal de régularisation est APPEND-ONLY en base : UPDATE, DELETE
 *      et TRUNCATE sont rejetés par les triggers ; l'INSERT est autorisé ;
 *      l'échappatoire d'exploitation (set_config app.historique_bypass, en
 *      TRANSACTION) reste réservée aux procédures de maintenance.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { SQL_DETECTION_ANOMALIES } from './anomalies-detect-sql';

const URL_RECETTE = process.env.DATABASE_URL_RECETTE ?? process.env.DATABASE_URL;
const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: URL_RECETTE }) });

const SOC = 'anomalies-detect-soc';
const PREFIX = 'anomalies-detect-dos-';

// Dossiers de fixture — un par situation de détection
const D_SAIN = `${PREFIX}sain`;
const D_BENEF = `${PREFIX}benef`;
const D_PIECES = `${PREFIX}pieces`;
const D_RD = `${PREFIX}rd`;
const D_EN_PAIEMENT = `${PREFIX}enpaiement`;
const D_RAPPROCHE = `${PREFIX}rapproche`;
const D_ISA = `${PREFIX}isa`;
const D_SAGE = `${PREFIX}sage`;
const D_PAYE = `${PREFIX}paye`;
const D_REJETE = `${PREFIX}rejete`;
const D_CHRONO = `${PREFIX}chrono`;
const D_TECHNIQUE = `${PREFIX}technique`;

const H = {
  recuValide: [
    { date: '2026-01-10T08:00:00.000Z', statut: 'RECU', commentaire: 'Réception' },
    { date: '2026-02-10T08:00:00.000Z', statut: 'EN_ANALYSE', commentaire: 'Transmis' },
    { date: '2026-03-10T08:00:00.000Z', statut: 'VALIDE', commentaire: 'Validé par le service technique' },
  ],
  nonChrono: [
    { date: '2026-01-10T08:00:00.000Z', statut: 'RECU', commentaire: 'Réception' },
    { date: '2025-12-01T08:00:00.000Z', statut: 'EN_ANALYSE', commentaire: 'Antérieur à la réception (donnée d\u2019origine)' },
  ],
};

const DOSSIER_BASE = {
  societeId: SOC,
  dateReception: new Date('2026-01-05T08:00:00.000Z'),
  typeDossier: 'CONSULTATION_SIMPLE',
  montantReclame: '80000',
  source: 'MANUEL',
};

async function creerDossier(id: string, numero: string, over: Record<string, unknown> = {}) {
  await db.dossier.create({
    data: {
      id,
      numeroDossier: numero,
      beneficiaire: 'Recette Nom Fiche',
      ...DOSSIER_BASE,
      ...over,
    },
  });
}

describe.skipIf(!URL_RECETTE)('Suivi des anomalies — détection + journal append-only (PostgreSQL réel)', () => {
  beforeAll(async () => {
    if (!URL_RECETTE) return;
    // Nettoyage idempotent des fixtures précédentes
    await db.anomalieEvenement.deleteMany({ where: { anomalie: { dossierId: { startsWith: PREFIX } } } });
    await db.anomalie.deleteMany({ where: { dossierId: { startsWith: PREFIX } } });
    await db.dossier.deleteMany({ where: { id: { startsWith: PREFIX } } });
    await db.assure.deleteMany({ where: { societeId: SOC } });
    await db.societe.deleteMany({ where: { id: SOC } });

    await db.societe.create({ data: { id: SOC, nom: 'Recette Anomalies', actif: true } });

    // Dossier SAIN : bénéficiaire concordant avec une fiche du référentiel
    await db.assure.create({ data: { id: 'anomalies-detect-assure', societeId: SOC, nom: 'Recette Nom Fiche', typeBeneficiaire: 'ASSURE' } });
    await creerDossier(D_SAIN, 'DOS-2099-000001');

    // Bénéficiaire sans correspondance dans le référentiel
    await creerDossier(D_BENEF, 'DOS-2099-000002', { beneficiaire: 'ZZ Recette Bénéficiaire Inconnu' });

    // Pièces déclarées sans aucun justificatif
    await creerDossier(D_PIECES, 'DOS-2099-000003', { nombrePiecesDeclare: 4 });

    // RD sans référence de demande
    await creerDossier(D_RD, 'DOS-2099-000004', { categorieDossier: 'REMBOURSEMENT_ASSURE' });

    // EN_PAIEMENT sans rapprochement / EN_PAIEMENT avec rapprochement confirmé
    // (les deux portent un gestionnaire technique identifié et un événement
    // reconstitué EN_COMPTABILITE : la divergence de statut est déjà couverte)
    const gest = await db.gestionnaire.create({ data: { id: 'anomalies-detect-gest', nom: 'Recette Tech', service: 'TECHNIQUE' } });
    const histoComplet = [
      ...H.recuValide,
      { date: '2026-03-12T08:00:00.000Z', statut: 'EN_COMPTABILITE', commentaire: 'Décompte reçu en comptabilité' },
    ];
    await creerDossier(D_EN_PAIEMENT, 'DOS-2099-000005', { statut: 'EN_PAIEMENT', historique: JSON.stringify(histoComplet), gestionnaireTechniqueId: gest.id });
    await creerDossier(D_RAPPROCHE, 'DOS-2099-000006', {
      statut: 'EN_PAIEMENT',
      historique: JSON.stringify(histoComplet),
      gestionnaireTechniqueId: gest.id,
      montantISA: '80000',
      montantCompta: '80000',
      dateRapprochement: new Date('2026-03-15T08:00:00.000Z'),
    });

    // Sources ISA / SAGE sans montants d'import
    await creerDossier(D_ISA, 'DOS-2099-000007', { source: 'ISA' });
    await creerDossier(D_SAGE, 'DOS-2099-000008', { source: 'SAGE' });

    // PAYÉ avec écart montantPaye ≠ montantValide
    await creerDossier(D_PAYE, 'DOS-2099-000009', {
      statut: 'PAYE',
      historique: JSON.stringify([...H.recuValide, { date: '2026-04-10T08:00:00.000Z', statut: 'PAYE', commentaire: 'Paiement effectué' }]),
      montantValide: '70000',
      montantPaye: '65000',
    });

    // REJETÉ dont l'historique s'arrête à REÇU
    await creerDossier(D_REJETE, 'DOS-2099-000010', {
      statut: 'REJETE',
      historique: JSON.stringify([{ date: '2026-01-10T08:00:00.000Z', statut: 'RECU', commentaire: 'Réception' }]),
      motifRejet: 'Pièces insuffisantes (recette)',
    });

    // Historique d'origine non chronologique
    await creerDossier(D_CHRONO, 'DOS-2099-000011', { historique: JSON.stringify(H.nonChrono) });

    // Intervention technique avec gestionnaire IDENTIFIÉ : ne doit PAS être détecté
    await creerDossier(D_TECHNIQUE, 'DOS-2099-000012', {
      historique: JSON.stringify(H.recuValide),
      gestionnaireTechniqueId: gest.id,
    });
  });

  afterAll(async () => {
    if (!URL_RECETTE) return;
    // Le journal est append-only : le nettoyage des fixtures passe par le
    // bypass d'exploitation, dans une transaction dédiée (cf. procédures de
    // maintenance — jamais depuis l'application).
    await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SELECT set_config('app.historique_bypass', 'on', true)");
      await tx.anomalieEvenement.deleteMany({ where: { anomalie: { dossierId: { startsWith: PREFIX } } } });
      await tx.anomalie.deleteMany({ where: { dossierId: { startsWith: PREFIX } } });
    });
    await db.dossier.deleteMany({ where: { id: { startsWith: PREFIX } } });
    await db.assure.deleteMany({ where: { societeId: SOC } });
    await db.gestionnaire.deleteMany({ where: { id: 'anomalies-detect-gest' } });
    await db.societe.deleteMany({ where: { id: SOC } });
    await db.$disconnect();
  });

  it('1. La détection renvoie les bons types et N\u2019ÉTEND pas aux dossiers sains', async () => {
    const lignes = await db.$queryRawUnsafe<{ dossierId: string; type: string }[]>(SQL_DETECTION_ANOMALIES);
    // Un dossier peut porter PLUSIEURS types d'anomalies (ex : un EN_PAIEMENT
    // engagé sans preuve détecte à la fois le rapprochement manquant et le
    // saut d'historique) — la Map porte la LISTE des types par dossier.
    const mine = new Map<string, Set<string>>();
    for (const l of lignes.filter((x) => x.dossierId.startsWith(PREFIX))) {
      if (!mine.has(l.dossierId)) mine.set(l.dossierId, new Set());
      mine.get(l.dossierId)!.add(l.type);
    }
    const types = (d: string) => mine.get(d) ?? new Set<string>();

    expect(types(D_BENEF)).toContain('BENEF_ABSENT_REFERENTIEL');
    expect(types(D_PIECES)).toContain('PIECES_DECLAREES_ABSENTES');
    expect(types(D_RD)).toContain('DEMANDE_RD_MANQUANTE');
    expect(types(D_EN_PAIEMENT)).toContain('EN_PAIEMENT_SANS_RAPPROCHEMENT');
    expect(types(D_ISA)).toContain('SOURCE_ISA_SANS_MONTANT');
    expect(types(D_SAGE)).toContain('SOURCE_SAGE_SANS_MONTANT');
    expect(types(D_PAYE)).toContain('PAYE_VALIDE_DIVERGENTS');
    expect(types(D_REJETE)).toContain('STATUT_DIVERGENT_HISTORIQUE');
    expect(types(D_CHRONO)).toContain('HISTO_NON_CHRONO');
    expect(types(D_TECHNIQUE)).not.toContain('GEST_TECHNIQUE_NON_IDENTIFIE'); // gestionnaire identifié
    expect(types(D_SAIN)).not.toContain('BENEF_ABSENT_REFERENTIEL'); // bénéficiaire concordant
    expect(types(D_RAPPROCHE)).not.toContain('EN_PAIEMENT_SANS_RAPPROCHEMENT'); // rapprochement confirmé
  });

  it('2. Insertion idempotente : createMany skipDuplicates ne crée jamais de doublon', async () => {
    const detectees = await db.$queryRawUnsafe<{ dossierId: string; type: string; serviceResponsable: string; priorite: string; detail: string }[]>(SQL_DETECTION_ANOMALIES);
    const mine = detectees.filter((l) => l.dossierId.startsWith(PREFIX));
    expect(mine.length).toBeGreaterThanOrEqual(9);

    // Le rescan POSE LA MÊME liste deux fois (comme POST /api/anomalies/rescan)
    const data = mine.map((l) => ({
      dossierId: l.dossierId,
      type: l.type,
      serviceResponsable: l.serviceResponsable,
      priorite: l.priorite,
      detail: l.detail,
      etat: 'A_TRAITER',
    }));
    const r1 = await db.anomalie.createMany({ data, skipDuplicates: true });
    expect(r1.count).toBe(mine.length);
    // Simuler un état « travaillé » sur une anomalie, puis re-rescan :
    // la ligne doit rester INTACTE (aucune réinitialisation)
    const cible = await db.anomalie.findFirst({ where: { dossierId: D_BENEF } });
    expect(cible).toBeTruthy();
    await db.anomalie.update({ where: { id: cible!.id }, data: { etat: 'EN_COURS_VERIFICATION' } });
    const r2 = await db.anomalie.createMany({ data, skipDuplicates: true });
    expect(r2.count).toBe(0);
    const apres = await db.anomalie.findUnique({ where: { id: cible!.id } });
    expect(apres?.etat).toBe('EN_COURS_VERIFICATION');
  });

  it('3. Journal append-only : UPDATE / DELETE / TRUNCATE rejetés en base, INSERT autorisé', async () => {
    const cible = await db.anomalie.findFirst({ where: { dossierId: D_BENEF } });
    expect(cible).toBeTruthy();

    const evt = await db.anomalieEvenement.create({
      data: { anomalieId: cible!.id, action: 'DETECTION', nouvelEtat: 'A_TRAITER', detail: 'Détection (recette)' },
    });

    await expect(db.anomalieEvenement.update({
      where: { id: evt.id },
      data: { detail: 'Réécriture interdite' },
    })).rejects.toThrow(/ANOMALIE_JOURNAL_IMMUTABLE/);

    await expect(db.anomalieEvenement.delete({ where: { id: evt.id } })).rejects.toThrow(/ANOMALIE_JOURNAL_IMMUTABLE/);

    await expect(db.$executeRawUnsafe('TRUNCATE TABLE "AnomalieEvenement"')).rejects.toThrow(/ANOMALIE_JOURNAL_IMMUTABLE/);

    // La ligne reste intacte après les échecs
    const verif = await db.anomalieEvenement.findUnique({ where: { id: evt.id } });
    expect(verif?.detail).toBe('Détection (recette)');

    // Échappatoire d'exploitation : bypass TRANSACTIONNEL uniquement
    await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SELECT set_config('app.historique_bypass', 'on', true)");
      await tx.anomalieEvenement.update({ where: { id: evt.id }, data: { detail: 'Réécriture autorisée par procédure d\u2019exploitation' } });
    });
    const fin = await db.anomalieEvenement.findUnique({ where: { id: evt.id } });
    expect(fin?.detail).toContain('procédure d\u2019exploitation');
    // Hors transaction, le bypass n'est pas actif : réécriture re-refusée
    await expect(db.anomalieEvenement.update({
      where: { id: evt.id },
      data: { detail: 'tentative hors bypass' },
    })).rejects.toThrow(/ANOMALIE_JOURNAL_IMMUTABLE/);
  });

  it('4. Le service responsable est correctement affecté par type (répartition §10)', async () => {
    const verif = async (dossierId: string, type: string, service: string) => {
      const a = await db.anomalie.findFirst({ where: { dossierId, type } });
      expect(a, `${type} sur ${dossierId}`).toBeTruthy();
      expect(a?.serviceResponsable).toBe(service);
    };
    await verif(D_BENEF, 'BENEF_ABSENT_REFERENTIEL', 'ACCUEIL');
    await verif(D_PIECES, 'PIECES_DECLAREES_ABSENTES', 'ACCUEIL');
    await verif(D_RD, 'DEMANDE_RD_MANQUANTE', 'ACCUEIL');
    await verif(D_EN_PAIEMENT, 'EN_PAIEMENT_SANS_RAPPROCHEMENT', 'COMPTABILITE');
    await verif(D_ISA, 'SOURCE_ISA_SANS_MONTANT', 'COMPTABILITE');
    await verif(D_SAGE, 'SOURCE_SAGE_SANS_MONTANT', 'COMPTABILITE');
    await verif(D_PAYE, 'PAYE_VALIDE_DIVERGENTS', 'COMPTABILITE');
    await verif(D_REJETE, 'STATUT_DIVERGENT_HISTORIQUE', 'AUDIT');
    await verif(D_CHRONO, 'HISTO_NON_CHRONO', 'AUDIT');
  });
});
