/**
 * Tests de delaiServiceHorsSuspensions — limitation C (délai moyen RS brut
 * hors suspensions, PR #26 §5.3). Règles vérifiées :
 *   - brut = fin − début effectif (dateDebut, sinon dateAffectation) ;
 *   - net  = brut − Σ suspensions intersectées (tempsActifMs du moteur KPI) ;
 *   - étapes ouvertes : fin de mesure = la date du jour ;
 *   - aucun historique reconstruit : horodatages incohérents exclus + comptés.
 * Le module importe le moteur KPI (qui référence la base) : la base est
 * simulée — la logique testée ici est 100 % pure.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/db', () => ({ db: {} }));

import { delaiServiceHorsSuspensions, type EtapeDelaiEntree } from './service';

const MS_JOUR = 86_400_000;
const T0 = new Date('2026-01-01T08:00:00Z');
const d = (jours: number) => new Date(T0.getTime() + jours * MS_JOUR);
const FIN = d(100);

function etape(partial: Partial<EtapeDelaiEntree> & { dateAffectation?: Date }): EtapeDelaiEntree {
  return {
    dateAffectation: partial.dateAffectation ?? T0,
    dateDebut: partial.dateDebut ?? null,
    dateFin: partial.dateFin ?? null,
    suspensions: partial.suspensions ?? [],
  };
}

describe('delaiServiceHorsSuspensions — cas du cahier des charges (limitation C)', () => {
  it('1. aucun événement de suspension : brut = net, suspensions = 0', () => {
    const agg = delaiServiceHorsSuspensions([etape({ dateDebut: T0, dateFin: d(5) })], FIN);
    expect(agg.nbEtapes).toBe(1);
    expect(agg.nbIncoherentes).toBe(0);
    expect(agg.brutMoyenJours).toBe(5);
    expect(agg.suspMoyenJours).toBe(0);
    expect(agg.netMoyenJours).toBe(5);
  });

  it('2. une seule suspension fermée : net = brut − durée suspendue', () => {
    const agg = delaiServiceHorsSuspensions(
      [etape({ dateDebut: T0, dateFin: d(10), suspensions: [{ suspenduA: d(3), reprisA: d(6), motif: "DEMO" }] })],
      FIN,
    );
    expect(agg.brutMoyenJours).toBe(10);
    expect(agg.suspMoyenJours).toBe(3);
    expect(agg.netMoyenJours).toBe(7);
  });

  it('3. plusieurs suspensions successives : cumulées', () => {
    const agg = delaiServiceHorsSuspensions(
      [
        etape({
          dateDebut: T0,
          dateFin: d(20),
          suspensions: [
            { suspenduA: d(2), reprisA: d(4), motif: "DEMO" },   // 2 j
            { suspenduA: d(10), reprisA: d(15), motif: "DEMO" }, // 5 j
          ],
        }),
      ],
      FIN,
    );
    expect(agg.suspMoyenJours).toBe(7);
    expect(agg.netMoyenJours).toBe(13);
    expect(agg.brutMoyenJours).toBe(20);
  });

  it('4. suspension encore ouverte (reprisA null) : coule jusqu\'à la fin de mesure', () => {
    const agg = delaiServiceHorsSuspensions(
      [etape({ dateDebut: T0, dateFin: null, suspensions: [{ suspenduA: d(5), reprisA: null, motif: "DEMO" }] })],
      d(12),
    );
    // fin de mesure = 12 j ; brut = 12 ; suspendu du jour 5 au jour 12 = 7 j ; net = 5
    expect(agg.nbOuvertes).toBe(1);
    expect(agg.brutMoyenJours).toBe(12);
    expect(agg.suspMoyenJours).toBe(7);
    expect(agg.netMoyenJours).toBe(5);
  });

  it('5. suspension commencée avant le début (fenêtre partiellement hors étape) : seule l\'intersection compte', () => {
    const agg = delaiServiceHorsSuspensions(
      [etape({ dateDebut: T0, dateFin: d(10), suspensions: [{ suspenduA: d(-5), reprisA: d(2), motif: "DEMO" }] })],
      FIN,
    );
    // intersection [T0 ; d(2)] = 2 j
    expect(agg.suspMoyenJours).toBe(2);
    expect(agg.netMoyenJours).toBe(8);
  });

  it('6. suspension qui se termine après la fin d\'étape : bornée à la fin', () => {
    const agg = delaiServiceHorsSuspensions(
      [etape({ dateDebut: T0, dateFin: d(8), suspensions: [{ suspenduA: d(6), reprisA: d(30), motif: "DEMO" }] })],
      FIN,
    );
    // intersection [d(6) ; d(8)] = 2 j
    expect(agg.suspMoyenJours).toBe(2);
    expect(agg.netMoyenJours).toBe(6);
  });

  it('7. dossier encore en cours (dateFin null) : mesuré jusqu\'à la date du jour (règle KPI)', () => {
    const agg = delaiServiceHorsSuspensions([etape({ dateDebut: T0 })], d(9));
    expect(agg.nbOuvertes).toBe(1);
    expect(agg.brutMoyenJours).toBe(9);
    expect(agg.netMoyenJours).toBe(9);
  });

  it('8. historique incomplet (dateDebut null) : repli sur dateAffectation (« traitement instantané »)', () => {
    const agg = delaiServiceHorsSuspensions([etape({ dateAffectation: T0, dateFin: d(3) })], FIN);
    expect(agg.brutMoyenJours).toBe(3);
    expect(agg.netMoyenJours).toBe(3);
  });

  it('9. événement incohérent (fin ≤ début) : exclu du calcul ET compté — jamais reconstruit', () => {
    const agg = delaiServiceHorsSuspensions(
      [
        etape({ dateDebut: d(5), dateFin: d(2) }), // incohérent (fin < début)
        etape({ dateDebut: T0, dateFin: d(4) }),   // valide
      ],
      FIN,
    );
    expect(agg.nbIncoherentes).toBe(1);
    expect(agg.nbEtapes).toBe(1);
    expect(agg.brutMoyenJours).toBe(4);
  });

  it('10. étape fermée instantanément (dateFin = dateAffectation, sans dateDebut) : durée nulle, non incohérente', () => {
    const agg = delaiServiceHorsSuspensions([etape({ dateAffectation: T0, dateFin: T0 })], FIN);
    expect(agg.nbIncoherentes).toBe(0);
    expect(agg.nbEtapes).toBe(1);
    expect(agg.brutMoyenJours).toBe(0);
    expect(agg.netMoyenJours).toBe(0);
  });

  it('11. moyennes exactes sur plusieurs étapes (2 décimales, jours)', () => {
    const agg = delaiServiceHorsSuspensions(
      [
        etape({ dateDebut: T0, dateFin: d(10) }),
        etape({ dateAffectation: T0, dateDebut: T0, dateFin: d(1) }),
      ],
      FIN,
    );
    // (10 + 1) / 2 = 5,5 j
    expect(agg.brutMoyenJours).toBe(5.5);
    expect(agg.netMoyenJours).toBe(5.5);
    expect(agg.suspMoyenJours).toBe(0);
  });

  it('12. aucune étape exploitable : agrégat nul (l\'appelant renvoie un état vide explicite)', () => {
    const agg = delaiServiceHorsSuspensions([], FIN);
    expect(agg.nbEtapes).toBe(0);
    expect(agg.brutMoyenJours).toBeNull();
    expect(agg.suspMoyenJours).toBeNull();
    expect(agg.netMoyenJours).toBeNull();
  });
});
