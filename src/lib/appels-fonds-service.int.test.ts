/**
 * AUDIT RÉSERVES 2026-12-18 — test d'intégration PostgreSQL du service des
 * appels de fonds (dépenses réelles par société et par mois).
 *
 * Régression verrouillée : la requête brute de depensesReellesParSocieteMois
 * groupait par l'ordinal 1 ("societeId") au lieu de l'expression
 * date_trunc('month', "datePaiement") → PostgreSQL 42803 (« column must
 * appear in the GROUP BY clause ») → HTTP 500 silencieux sur le calcul du
 * montant proposé à la création d'un appel (découvert en validation
 * navigateur réelle, 18/12/2026). Ce test parle à un VRAI PostgreSQL :
 * sans DATABASE_URL, la suite est sautée (skipIf) — aucun mock.
 *
 *   DATABASE_URL=postgresql://… npx vitest run src/lib/appels-fonds-service.int.test.ts
 */
import { suite, it, expect } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

const URL_RECETTE = process.env.DATABASE_URL_RECETTE ?? process.env.DATABASE_URL;
const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: URL_RECETTE }) });

suite.skipIf(!URL_RECETTE)('appels-fonds-service sur PostgreSQL réel', () => {
  it('depensesReellesParSocieteMois : la requête brute GROUP BY s\'exécute (régression 42803)', async () => {
    const { depensesReellesParSocieteMois } = await import('./appels-fonds-service');
    const annee = new Date().getUTCFullYear();
    const depenses = await depensesReellesParSocieteMois(
      new Date(Date.UTC(annee, 0, 1)),
      new Date(Date.UTC(annee + 1, 0, 1)),
    );
    // La requête aboutit (avant : PrismaClientKnownRequestError P2010 / 42803).
    expect(depenses instanceof Map).toBe(true);
    for (const parMois of depenses.values()) {
      expect(parMois instanceof Map).toBe(true);
      for (const total of parMois.values()) {
        expect(Number.isFinite(total)).toBe(true);
        expect(total).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it('cohérence : la somme par société+mois égalise la somme SQL directe', async () => {
    const { depensesReellesParSocieteMois } = await import('./appels-fonds-service');
    const annee = new Date().getUTCFullYear();
    const depenses = await depensesReellesParSocieteMois(
      new Date(Date.UTC(annee, 0, 1)),
      new Date(Date.UTC(annee + 1, 0, 1)),
    );
    const direct = await db.$queryRaw<{ societeId: string; mois: number; total: string }[]>`
      SELECT "societeId", EXTRACT(MONTH FROM date_trunc('month', "datePaiement"))::int AS mois,
             SUM("montantPaye")::text AS total
      FROM "Dossier"
      WHERE "montantPaye" IS NOT NULL
        AND "datePaiement" >= ${new Date(Date.UTC(annee, 0, 1))}
        AND "datePaiement" < ${new Date(Date.UTC(annee + 1, 0, 1))}
      GROUP BY "societeId", date_trunc('month', "datePaiement")`;
    let sommeService = 0;
    for (const parMois of depenses.values()) {
      for (const total of parMois.values()) sommeService += total;
    }
    let sommeDirecte = 0;
    for (const r of direct) sommeDirecte += Number(r.total);
    expect(Math.abs(sommeService - sommeDirecte)).toBeLessThan(0.01);
  });

  it('repartition des dépenses trimestrielles : 3 mois par période', async () => {
    const { repartirDepensesParPeriode } = await import('./appels-fonds-service');
    const parMois = new Map([[0, 100], [1, 200], [2, 300], [3, 400]]);
    const trimestres = repartirDepensesParPeriode(parMois, 'TRIMESTRIELLE');
    expect(trimestres[0]).toBe(600); // janv+févr+mars
    expect(trimestres[1]).toBe(400); // avril seul
  });
});
