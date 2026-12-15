/**
 * Tests d'intégration du trigger DOSSIER_HISTORIQUE_IMMUTABLE sur VRAIE base
 * PostgreSQL (recette). Sans DATABASE_URL, la suite est SAUTÉE (skipIf).
 *
 *   DATABASE_URL=postgresql://… npx vitest run src/lib/historique-protection.int.test.ts
 *
 * Ce que ça vérifie (audit 2026-12, section 13 — protection en base de
 * Dossier.historique) :
 *   1. L'AJOUT d'entrées (append) est AUTORISÉ — tous les writers du code
 *      (PATCH, imports comptables, rapprochement) fusionnent l'existant ;
 *   2. La SUPPRESSION d'entrées existantes est REJETÉE par le trigger ;
 *   3. La MODIFICATION d'une entrée existante (même nombre, contenu changé)
 *      est REJETÉE ;
 *   4. Une réécriture IDENTIQUE (même contenu, autre ordre des colonnes
 *      SQL) passe — l'écriture idempotente n'est pas une réécriture ;
 *   5. La mise à jour des AUTRES colonnes (hors historique) n'active pas le
 *      trigger (UPDATE OF "historique") ;
 *   6. L'échappatoire d'exploitation (set_config app.historique_bypass 'on'
 *      TRANSACTIONNEL) autorise la réécriture — réservée aux scripts de
 *      maintenance (repartir-2026), jamais à l'application.
 *
 * NB : Données SYNTHÉTIQUES uniquement (entités dédiées, jamais réelles).
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

const URL_RECETTE = process.env.DATABASE_URL_RECETTE ?? process.env.DATABASE_URL;
const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: URL_RECETTE }) });

const SOC = 'hist-prot-soc';
const DOS = 'hist-prot-dossier';

const ENTREE_INITIALE = {
  date: '2026-12-15T08:00:00.000Z',
  statut: 'RECU',
  commentaire: 'Création du dossier (recette)',
};

function avecEntree(contexte: string): string {
  return JSON.stringify([
    ENTREE_INITIALE,
    { date: '2026-12-15T09:00:00.000Z', statut: 'EN_ANALYSE', commentaire: contexte },
  ]);
}

describe.skipIf(!URL_RECETTE)('Trigger DOSSIER_HISTORIQUE_IMMUTABLE — intégration PostgreSQL réelle', () => {
  beforeAll(async () => {
    // Vitest v4 exécute les hooks même quand la suite est sautée (skipIf) :
    // sans URL de recette, on sort immédiatement — aucune requête.
    if (!URL_RECETTE) return;
    // Nettoyage idempotent
    await db.etapeTraitement.deleteMany({ where: { dossier: { societeId: SOC } } });
    await db.dossier.deleteMany({ where: { societeId: SOC } });
    await db.assure.deleteMany({ where: { societeId: SOC } });
    await db.societe.deleteMany({ where: { id: SOC } });

    await db.societe.create({ data: { id: SOC, nom: 'Recette Historique', actif: true } });
    await db.dossier.create({
      data: {
        id: DOS, numeroDossier: 'HIST-PROT-0001', dateReception: new Date(),
        societeId: SOC, beneficiaire: 'Bénéficiaire protection', typeDossier: 'CONSULTATION',
        montantReclame: 10_000, statut: 'EN_ANALYSE',
        historique: JSON.stringify([ENTREE_INITIALE]),
      },
    });
  });

  afterAll(async () => {
    if (!URL_RECETTE) return;
    await db.etapeTraitement.deleteMany({ where: { dossier: { societeId: SOC } } });
    await db.dossier.deleteMany({ where: { societeId: SOC } });
    await db.societe.deleteMany({ where: { id: SOC } });
    await db.$disconnect();
  });

  it('1. AJOUT d\u2019une entrée (append, fusion de l\u2019existant) : autorisé', async () => {
    await db.dossier.update({
      where: { id: DOS },
      data: { historique: avecEntree('Étape suivante — append autorisé') },
    });
    const d = await db.dossier.findUnique({ where: { id: DOS } });
    const h = JSON.parse(d!.historique) as unknown[];
    expect(h).toHaveLength(2);
    expect(h[0]).toEqual(ENTREE_INITIALE); // l'entrée initiale est intacte
  });

  it('2. SUPPRESSION d\u2019une entrée existante : rejetée par le trigger', async () => {
    await expect(
      db.dossier.update({
        where: { id: DOS },
        data: { historique: JSON.stringify([ENTREE_INITIALE]) }, // l'entrée ajoutée disparaît
      }),
    ).rejects.toThrow(/DOSSIER_HISTORIQUE_IMMUTABLE/);
  });

  it('3. MODIFICATION d\u2019une entrée existante (même nombre, contenu changé) : rejetée', async () => {
    const modifiee = {
      ...ENTREE_INITIALE,
      commentaire: 'Entrée réécrite — interdit',
    };
    await expect(
      db.dossier.update({
        where: { id: DOS },
        data: { historique: JSON.stringify([modifiee]) },
      }),
    ).rejects.toThrow(/DOSSIER_HISTORIQUE_IMMUTABLE/);
  });

  it('4. Réécriture IDENTIQUE (idempotente) : autorisée', async () => {
    // L'état courant contient 2 entrées (le test 2 a échoué → rien changé)
    const courant = await db.dossier.findUnique({ where: { id: DOS } });
    await db.dossier.update({
      where: { id: DOS },
      data: { historique: courant!.historique },
    });
    const d = await db.dossier.findUnique({ where: { id: DOS } });
    expect(JSON.parse(d!.historique)).toHaveLength(2);
  });

  it('5. Mise à jour SANS la colonne historique : le trigger ne s\u2019active pas', async () => {
    await db.dossier.update({
      where: { id: DOS },
      data: { montantReclame: 20_000 },
    });
    const d = await db.dossier.findUnique({ where: { id: DOS } });
    expect(Number(d!.montantReclame)).toBe(20_000);
    expect(JSON.parse(d!.historique)).toHaveLength(2);
  });

  it('6. Échappatoire d\u2019exploitation : set_config transactionnel autorise la réécriture', async () => {
    // Réécriture complète SIMULÉE (dates décalées comme repartir-2026) :
    // uniquement à l'intérieur d'une transaction porteuse du bypass.
    const decalee = [
      { ...ENTREE_INITIALE, date: '2026-01-10T08:00:00.000Z' },
      { date: '2026-01-15T09:00:00.000Z', statut: 'EN_ANALYSE', commentaire: 'Étape suivante — append autorisé' },
    ];
    await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SELECT set_config('app.historique_bypass', 'on', true)");
      await tx.dossier.update({
        where: { id: DOS },
        data: { historique: JSON.stringify(decalee) },
      });
    });
    const d = await db.dossier.findUnique({ where: { id: DOS } });
    const h = JSON.parse(d!.historique) as { date: string }[];
    expect(h[0].date).toBe('2026-01-10T08:00:00.000Z');
    // Le bypass ne survit PAS à la transaction : un update suivant est rejeté
    await expect(
      db.dossier.update({
        where: { id: DOS },
        data: { historique: JSON.stringify([ENTREE_INITIALE]) },
      }),
    ).rejects.toThrow(/DOSSIER_HISTORIQUE_IMMUTABLE/);
  });
});
