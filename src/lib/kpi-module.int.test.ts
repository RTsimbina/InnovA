/**
 * Tests d'intégration du module KPI sur VRAIE base PostgreSQL (recette).
 * Sans DATABASE_URL, la suite est SAUTÉE (skipIf) — aucun mock : si ces tests
 * s'exécutent, ils parlent à un vrai PostgreSQL.
 *
 *   DATABASE_URL=postgresql://… npx vitest run src/lib/kpi-module.int.test.ts
 *
 * Scénarios couverts (cahier des charges §12) :
 *   - dossier transféré entre deux collaborateurs (périodes séparées) ;
 *   - dossier suspendu puis repris (temps actif) ;
 *   - dossier retourné pour correction (événement traçable) ;
 *   - plusieurs collaborateurs simultanés (non double comptage) ;
 *   - dossier dépassant le délai cible (alertes) ;
 *   - changement d'objectif de délai (versionnage + journal immuable) ;
 *   - cohérence tableau de bord ↔ export Excel ;
 *   - contrôles de la matrice de permissions (tentative d'accès à autrui).
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import ExcelJS from 'exceljs';
import { matchPermission } from '@/lib/api-permissions';
import { logParametreChange } from '@/lib/audit-log';
import {
  synchroniserEtapes, marquerDebutTraitement, suspendreEtape, reprendreEtape,
  enregistrerRetourCorrection, ouvrirEtapeControleMedical, fermerEtapeControleMedical,
} from '@/lib/kpi-etapes';
import {
  chargerEtapesPeriode, chargerObjectifs, chargerSeuils, chargerCalendrier,
  calculerPerformance, calculerAlertes, objectifPour, objectifPourDate,
} from '@/lib/kpi-performance';
import type { ObjectifLigne } from '@/lib/kpi-performance';
import { genererExcelKpi } from '@/lib/kpi-export';
import { calculerDetailCollaborateur, type EtapeDetail } from '@/lib/kpi-detail';
import { MoteurJoursOuvres } from './jours-ouvres';

const URL_RECETTE = process.env.DATABASE_URL_RECETTE ?? process.env.DATABASE_URL;
const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: URL_RECETTE }) });

const SOC = 'kpi-int-soc';
const G1 = 'kpi-int-gest1';
const G2 = 'kpi-int-gest2';
const ADMIN = 'kpi-int-admin';
const COL1 = 'kpi-int-col1';
const COL2 = 'kpi-int-col2';
const D1 = 'kpi-int-dossier1';
const D2 = 'kpi-int-dossier2';
const OBJ_ACCUEIL = 30;

async function sync(ctx: Parameters<typeof synchroniserEtapes>[1]) {
  await db.$transaction((tx) => synchroniserEtapes(tx, ctx));
}

describe.skipIf(!URL_RECETTE)('Module KPI — intégration PostgreSQL réelle', () => {
  beforeAll(async () => {
    // Vitest v4 exécute les hooks même quand la suite est sautée (skipIf) :
    // sans URL de recette, on sort immédiatement — aucune requête.
    if (!URL_RECETTE) return;
    // Nettoyage idempotent
    await db.etapeTraitement.deleteMany({ where: { dossier: { societeId: SOC } } });
    await db.objectifDelai.deleteMany({ where: { service: { in: ['ACCUEIL', 'TECHNIQUE'] }, creeParId: { in: [ADMIN, ''] } } });
    await db.dossier.deleteMany({ where: { societeId: SOC } });
    await db.gestionnaire.deleteMany({ where: { id: { in: [G1, G2] } } });
    await db.utilisateur.deleteMany({ where: { id: { in: [ADMIN, COL1, COL2] } } });
    await db.societe.deleteMany({ where: { id: SOC } });

    await db.societe.create({ data: { id: SOC, nom: 'Recette KPI Intégration', actif: true } });
    await db.gestionnaire.create({ data: { id: G1, nom: 'Gestionnaire 1', service: 'TECHNIQUE' } });
    await db.gestionnaire.create({ data: { id: G2, nom: 'Gestionnaire 2', service: 'TECHNIQUE' } });
    await db.utilisateur.create({ data: { id: ADMIN, email: 'kpi-admin@recette.test', nom: 'Admin Recette', password: 'x', role: 'ADMINISTRATEUR' } });
    await db.utilisateur.create({ data: { id: COL1, email: 'kpi-col1@recette.test', nom: 'Collaborateur 1', password: 'x', role: 'ACCUEIL' } });
    await db.utilisateur.create({ data: { id: COL2, email: 'kpi-col2@recette.test', nom: 'Collaborateur 2', password: 'x', role: 'TECHNIQUE' } });

    await db.dossier.create({
      data: {
        id: D1, numeroDossier: 'KPI-INT-0001', dateReception: new Date(),
        societeId: SOC, beneficiaire: 'Bénéficiaire 1', typeDossier: 'CONSULTATION',
        montantReclame: 10000, statut: 'RECU',
      },
    });
    await db.dossier.create({
      data: {
        id: D2, numeroDossier: 'KPI-INT-0002', dateReception: new Date(),
        societeId: SOC, beneficiaire: 'Bénéficiaire 2', typeDossier: 'CONSULTATION',
        montantReclame: 20000, statut: 'RECU',
      },
    });
  });

  afterAll(async () => {
    if (!URL_RECETTE) return;
    await db.etapeTraitement.deleteMany({ where: { dossier: { societeId: SOC } } });
    await db.objectifDelai.deleteMany({ where: { creeParId: { in: [ADMIN, ''] } } });
    await db.dossier.deleteMany({ where: { societeId: SOC } });
    await db.gestionnaire.deleteMany({ where: { id: { in: [G1, G2] } } });
    await db.utilisateur.deleteMany({ where: { id: { in: [ADMIN, COL1, COL2] } } });
    await db.societe.deleteMany({ where: { id: SOC } });
    await db.$disconnect();
  });

  it('cycle complet : création, transition, réaffectation, suspension, retour, clôture', async () => {
    // 1. Création → étape ACCUEIL ouverte
    await sync({ dossierId: D1, statutAvant: null, statutApres: 'RECU', gestionnairesApres: {}, userId: COL1, userRole: 'ACCUEIL' });
    let ouverte = await db.etapeTraitement.findFirst({ where: { dossierId: D1, dateFin: null } });
    expect(ouverte?.service).toBe('ACCUEIL');
    expect(ouverte?.userId).toBe(COL1);

    // 2. Transition RECU → EN_ANALYSE (effectuée par col1/accueil) :
    //    ACCUEIL fermé, CONTRÔLE MÉDICAL ouvert — SERVICE_PAR_STATUT
    //    (workflow REÇU 2026-12) : l'analyse appartient au médecin conseil.
    await sync({ dossierId: D1, statutAvant: 'RECU', statutApres: 'EN_ANALYSE', gestionnairesApres: {}, userId: COL1, userRole: 'ACCUEIL' });
    const accueilFermee = await db.etapeTraitement.findFirst({ where: { dossierId: D1, service: 'ACCUEIL' } });
    expect(accueilFermee?.dateFin).not.toBeNull();
    const cmOuverte = await db.etapeTraitement.findFirst({ where: { dossierId: D1, dateFin: null } });
    expect(cmOuverte?.service).toBe('CONTROLE_MEDICAL');

    // 3. Transition EN_ANALYSE → VALIDE (validation médicale) : CONTRÔLE
    //    MÉDICAL fermé, TECHNIQUE ouvert au gestionnaire G1 — puis
    //    RÉAFFECTATION vers G2 : deux périodes TECHNIQUE séparées.
    await sync({ dossierId: D1, statutAvant: 'EN_ANALYSE', statutApres: 'VALIDE',
      gestionnairesApres: { TECHNIQUE: G1 }, userId: COL2, userRole: 'SANTE' });
    await new Promise((r) => setTimeout(r, 30)); // séparer les horodatages
    await sync({ dossierId: D1, statutAvant: 'VALIDE', statutApres: null,
      gestionnairesApres: { TECHNIQUE: G2 }, userId: COL2, userRole: 'TECHNIQUE' });
    const techEtapes = await db.etapeTraitement.findMany({
      where: { dossierId: D1, service: 'TECHNIQUE' }, orderBy: { dateAffectation: 'asc' },
    });
    expect(techEtapes).toHaveLength(2);
    expect(techEtapes[0].gestionnaireId).toBe(G1);
    expect(techEtapes[0].motifReaffectation).toContain('Réaffectation');
    expect(techEtapes[0].dateFin).not.toBeNull();
    expect(techEtapes[1].gestionnaireId).toBe(G2);
    expect(techEtapes[1].dateFin).toBeNull();

    // 4. Début de traitement marqué par col2 puis SUSPENSION/REPRISE
    await db.$transaction((tx) => marquerDebutTraitement(tx, D1, COL2, 'TECHNIQUE'));
    const suspension = await db.$transaction((tx) => suspendreEtape(tx, D1, 'Attente d\u2019une pièce complémentaire', COL2));
    const apres = await db.$transaction((tx) => reprendreEtape(tx, D1, COL2));
    expect(suspension.reprisA).toBeNull();
    expect(apres.reprisA).not.toBeNull();

    // 5. RETOUR POUR CORRECTION (statut conservé — le dossier est VALIDE)
    const retour = await db.$transaction((tx) => enregistrerRetourCorrection(tx, D1, 'VALIDE', COL2, 'Montant incohérent avec les soins'));
    expect(retour.type).toBe('RETOUR_CORRECTION');
    expect(retour.dateFin).not.toBeNull();

    // 6. Transitions jusqu'à PAYE → plus d'étape ouverte
    await sync({ dossierId: D1, statutAvant: 'VALIDE', statutApres: 'EN_COMPTABILITE', gestionnairesApres: {}, userId: COL2, userRole: 'TECHNIQUE' });
    const comptaOuverte = await db.etapeTraitement.findFirst({ where: { dossierId: D1, dateFin: null } });
    expect(comptaOuverte?.service).toBe('COMPTABILITE');
    await sync({ dossierId: D1, statutAvant: 'EN_COMPTABILITE', statutApres: 'PAYE', gestionnairesApres: {}, userId: COL2, userRole: 'COMPTABILITE' });
    const aucuneOuverte = await db.etapeTraitement.findFirst({ where: { dossierId: D1, dateFin: null } });
    expect(aucuneOuverte).toBeNull();
  }, 30000);

  it('KPI cohérents avec les étapes enregistrées (tableau de bord = moteur)', async () => {
    const periode = { debut: new Date(Date.now() - 24 * 3600 * 1000), fin: new Date(Date.now() + 24 * 3600 * 1000) };
    const [etapes, objectifs, seuils] = await Promise.all([
      chargerEtapesPeriode(periode, { societeId: SOC }),
      chargerObjectifs(),
      chargerSeuils(),
    ]);
    // D1 : 5 étapes TRAVAIL fermées (accueil, contrôle médical, tech×2,
    // compta) + 1 retour — workflow REÇU 2026-12 (EN_ANALYSE = contrôle médical) ;
    // D2 : aucune étape à ce stade (les siennes sont créées par les tests suivants)
    const d1 = etapes.filter((e) => e.dossierId === D1);
    expect(d1.filter((e) => e.type === 'TRAVAIL')).toHaveLength(5);
    expect(d1.filter((e) => e.type === 'RETOUR_CORRECTION')).toHaveLength(1);

    const perf = calculerPerformance(etapes, periode, objectifs, { inclureAnnuel: false });
    expect(perf.totalTraites).toBe(1); // distinct : D1 seul est clôturé
    expect(perf.enCours).toBe(0);
    const svcTech = perf.parService.find((s) => s.service === 'TECHNIQUE');
    expect(svcTech?.traites).toBe(2); // deux périodes de responsabilité fermées
    expect(svcTech?.tauxRetourCorrection).toBe(100); // 1 dossier retourné / 1 traité
    // 4 services présents dans le détail global (ADMINISTRATEUR voit tout)
    expect(perf.parService).toHaveLength(4);
  }, 30000);

  it('fiche individuelle : dossiers réellement affectés, délais en jours, interventions', async () => {
    const periode = { debut: new Date(Date.now() - 24 * 3600 * 1000), fin: new Date(Date.now() + 24 * 3600 * 1000) };
    // Les étapes de COL1 uniquement (identité compte — même chargeur que la route)
    const etapes = await chargerEtapesPeriode(periode, { societeId: SOC, userId: COL1 });
    // Objectifs INJECTÉS (indépendants de l'état de la base de recette partagée) :
    // ère HISTORIQUE ACCUEIL 30 min → la fiche doit afficher la cible en minutes
    // sans conversion (limite signalée), et ère actuelle COMPTABILITE 1 j ouvré.
    const objectifs: ObjectifLigne[] = [
      { service: 'ACCUEIL', typeDossier: null, delaiMinutes: 30, delaiJoursOuvres: null },
      { service: 'COMPTABILITE', typeDossier: null, delaiMinutes: null, delaiJoursOuvres: 1 },
    ];
    const [societes, retoursBruts] = await Promise.all([
      db.societe.findMany({ where: { id: { in: [...new Set(etapes.map((e) => e.dossier.societeId))] } }, select: { id: true, nom: true } }),
      db.etapeTraitement.findMany({
        where: { dossierId: { in: [...new Set(etapes.map((e) => e.dossierId))] }, type: 'RETOUR_CORRECTION' },
        select: { dossierId: true },
      }),
    ]);
    const retoursParDossier = new Map<string, number>();
    for (const r of retoursBruts) retoursParDossier.set(r.dossierId, (retoursParDossier.get(r.dossierId) ?? 0) + 1);
    const fiche = calculerDetailCollaborateur(etapes as unknown as EtapeDetail[], periode, objectifs, {
      nom: 'Collaborateur 1',
      finMesure: new Date(Math.min(periode.fin.getTime(), Date.now())),
      filtres: { page: 1, pageEnCours: 1, parPage: 20 },
      retoursParDossier,
      nomsSocietes: new Map(societes.map((s) => [s.id, s.nom])),
    });
    // D1 : l'étape ACCUEIL de COL1 est fermée dans la période → 1 dossier traité
    expect(fiche.traites.total).toBeGreaterThanOrEqual(1);
    expect(fiche.traites.lignes.some((l) => l.dossierId === D1)).toBe(true);
    const ligne = fiche.traites.lignes.find((l) => l.dossierId === D1)!;
    // Délai en JOURS OUVRES (0,xx j ouvré pour un traitement de quelques minutes)
    expect(ligne.delaiJoursOuvres).toBeLessThan(1);
    // Cible ACCUEIL ère historique (30 min calendaires) : affichée SANS conversion
    expect(ligne.delaiCibleJoursOuvres).toBeNull();
    expect(ligne.delaiCibleHistoriqueMinutes).toBe(30);
    expect(ligne.societe).toBe('Recette KPI Intégration');
    // Historique : les interventions de COL1 sur D1 (traitement + retour éventuel)
    expect(fiche.interventionsParDossier[D1].length).toBeGreaterThanOrEqual(1);
    expect(fiche.interventionsParDossier[D1].every((i) => i.dureeJoursOuvres === null || i.dureeJoursOuvres < 1)).toBe(true);
  }, 30000);

  it('alertes : dossier dépassant son délai cible détecté', async () => {
    // D2 : ouvrir une étape ACCUEIL vieillie artificiellement (8 jours calendaires)
    // — au-delà de TOUTE cible possible (ère historique 30 min comme ère actuelle
    // 2 jours ouvrés), quel que soit l'objectif en vigueur sur la base partagée.
    const vieux = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
    await db.etapeTraitement.create({
      data: {
        dossierId: D2, service: 'ACCUEIL', userId: COL1,
        type: 'TRAVAIL', source: 'CIRCUIT',
        dateAffectation: vieux, dateDebut: vieux,
        statutAvant: 'RECU',
      },
    });
    const periode = { debut: new Date(Date.now() - 24 * 3600 * 1000), fin: new Date(Date.now() + 24 * 3600 * 1000) };
    const [etapes, objectifs, seuils] = await Promise.all([
      chargerEtapesPeriode(periode, { societeId: SOC }),
      chargerObjectifs(),
      chargerSeuils(),
    ]);
    const alertes = calculerAlertes(etapes, periode, objectifs, seuils);
    const depasse = alertes.dossiersDepasses.find((a) => a.dossierId === D2);
    expect(depasse).toBeDefined();
    expect(depasse?.service).toBe('ACCUEIL');
    expect((depasse?.pourcentageObjectif ?? 0) >= 100).toBe(true);
    // Nettoyage immédiat pour ne pas fausser l'autre test
    await db.etapeTraitement.deleteMany({ where: { dossierId: D2 } });
  }, 30000);

  it('changement d\u2019objectif : versionnage + journal immuable', async () => {
    const request = new Request('http://localhost/api/kpi/objectifs', {
      method: 'POST', headers: { 'user-agent': 'vitest-int' },
    });
    // Le test doit être auto-suffisant (base de recette propre) : si aucune
    // version TECHNIQUE n'est en vigueur (pas de backfill exécuté), on crée
    // soi-même la valeur initiale — c'est sa fermeture qui est vérifiée.
    const ancienne = await db.objectifDelai.findFirst({ where: { service: 'TECHNIQUE', typeDossier: null, valideAu: null } })
      ?? await db.objectifDelai.create({
        data: { service: 'TECHNIQUE', typeDossier: null, delaiMinutes: 240, motif: 'Valeur initiale de test (recette)', creeParId: ADMIN },
      });
    const nouvelle = await db.$transaction(async (tx) => {
      if (ancienne) {
        await tx.objectifDelai.update({ where: { id: ancienne.id }, data: { valideAu: new Date() } });
      }
      const cree = await tx.objectifDelai.create({
        data: { service: 'TECHNIQUE', typeDossier: null, delaiMinutes: 180, motif: 'Décision interne de test (recette)', creeParId: ADMIN },
      });
      await logParametreChange({
        entite: 'ObjectifDelai', entiteId: cree.id, champ: 'delaiMinutes',
        ancienneValeur: ancienne?.delaiMinutes ?? null, nouvelleValeur: 180,
        modifiePar: 'Admin Recette', modifieParId: ADMIN,
        action: 'MODIFICATION', module: 'KPI',
        objet: 'Délai cible TECHNIQUE', motif: 'Décision interne de test (recette)', request,
      });
      return cree;
    });
    // Ancienne valeur conservée, nouvelle en vigueur
    const historique = await db.objectifDelai.findMany({ where: { service: 'TECHNIQUE', valideAu: { not: null } } });
    expect(historique.length).toBeGreaterThanOrEqual(1);
    expect(await db.objectifDelai.count({ where: { id: nouvelle.id, valideAu: null } })).toBe(1);
    const effet = objectifPour([{ service: 'TECHNIQUE', typeDossier: null, delaiMinutes: 180, delaiJoursOuvres: null }], 'TECHNIQUE', 'CONSULTATION');
    expect(effet.era).toBe('MINUTES');
    expect(effet.delaiMinutes).toBe(180);
    // Journal immuable : la ligne d'audit existe
    const audit = await db.historiqueParametre.findFirst({
      where: { entite: 'ObjectifDelai', entiteId: nouvelle.id, champ: 'delaiMinutes' },
    });
    expect(audit).not.toBeNull();
    expect(audit?.nouvelleValeur).toContain('180');
  }, 30000);

  it('bascule jours ouvrés : création d’un objectif ère ACTUELLE (versionnage + journal + era)', async () => {
    const request = new Request('http://localhost/api/kpi/objectifs', {
      method: 'POST', headers: { 'user-agent': 'vitest-int' },
    });
    const precedente = await db.objectifDelai.findFirst({ where: { service: 'COMPTABILITE', typeDossier: null, valideAu: null } });
    const creee = await db.$transaction(async (tx) => {
      if (precedente) {
        await tx.objectifDelai.update({ where: { id: precedente.id }, data: { valideAu: new Date() } });
      }
      const cree = await tx.objectifDelai.create({
        data: { service: 'COMPTABILITE', typeDossier: null, delaiJoursOuvres: 1, delaiMinutes: null, motif: 'Bascule jours ouvrés — test recette', creeParId: ADMIN },
      });
      await logParametreChange({
        entite: 'ObjectifDelai', entiteId: cree.id, champ: 'delaiJoursOuvres',
        ancienneValeur: precedente ? (precedente.delaiJoursOuvres ?? `${precedente.delaiMinutes} min`) : null,
        nouvelleValeur: 1,
        modifiePar: 'Admin Recette', modifieParId: ADMIN,
        action: 'MODIFICATION', module: 'KPI',
        objet: 'Délai cible COMPTABILITE (jours ouvrés)', motif: 'Bascule jours ouvrés — test recette', request,
      });
      return cree;
    });
    // Exactement une unité renseignée (CHECK en base) et ère actuelle résolue
    expect(creee.delaiJoursOuvres).toBe(1);
    expect(creee.delaiMinutes).toBeNull();
    const effet = objectifPour([
      { service: 'COMPTABILITE', typeDossier: null, delaiMinutes: null, delaiJoursOuvres: 1 },
    ], 'COMPTABILITE', null);
    expect(effet.era).toBe('JOURS_OUVRES');
    expect(effet.delaiJoursOuvres).toBe(1);
    // Journal immuable : audit champ delaiJoursOuvres
    const audit = await db.historiqueParametre.findFirst({
      where: { entite: 'ObjectifDelai', entiteId: creee.id, champ: 'delaiJoursOuvres' },
    });
    expect(audit).not.toBeNull();
  }, 30000);

  it('date d\u2019entrée en vigueur future : l\u2019objectif actuel reste en vigueur jusque-là (§6)', async () => {
    // Périmètre de test ISOLÉ via un type de dossier dédié (aucune collision
    // avec les objectifs globaux de la base de recette).
    const TYPE_TEST = 'EFFET_FUTUR_TEST';
    const nettoyage = () => db.objectifDelai.deleteMany({ where: { service: 'ACCUEIL', typeDossier: TYPE_TEST } });
    await nettoyage();

    // Version actuelle (immédiate) + version à effet FUTUR (+30 jours)
    const actuelle = await db.objectifDelai.create({
      data: { service: 'ACCUEIL', typeDossier: TYPE_TEST, delaiJoursOuvres: 1, delaiMinutes: null, motif: 'Version actuelle — test effet futur', creeParId: ADMIN },
    });
    const futur = await db.objectifDelai.create({
      data: {
        service: 'ACCUEIL', typeDossier: TYPE_TEST, delaiJoursOuvres: 3, delaiMinutes: null,
        valideDu: new Date(Date.now() + 30 * 24 * 3600 * 1000),
        motif: 'Décision programmée — test effet futur', creeParId: ADMIN,
      },
    });
    // Mise en cohérence du versionnage : l'actuelle ferme au jour de l'effet futur
    await db.objectifDelai.update({ where: { id: actuelle.id }, data: { valideAu: futur.valideDu } });

    try {
      // Sans fenêtre : SEULE la version applicable maintenant est chargée
      const maintenantChargees = await chargerObjectifs();
      const accueilMaintenant = maintenantChargees.filter((o) => o.service === 'ACCUEIL' && o.typeDossier === TYPE_TEST);
      expect(accueilMaintenant).toHaveLength(1);
      expect(accueilMaintenant[0].delaiJoursOuvres).toBe(1);
      // La version future est bien en base (valideAu nul) mais pas encore applicable
      expect(await db.objectifDelai.count({ where: { id: futur.id, valideAu: null } })).toBe(1);

      // Avec fenêtre recouvrant les deux dates : les DEUX versions sont chargées
      const fenetre = { debut: new Date(Date.now() - 24 * 3600 * 1000), fin: new Date(Date.now() + 40 * 24 * 3600 * 1000) };
      const periodeChargees = await chargerObjectifs(undefined, fenetre);
      expect(periodeChargees.filter((o) => o.service === 'ACCUEIL' && o.typeDossier === TYPE_TEST)).toHaveLength(2);

      // Résolution par époque : 1 j ouvré aujourd'hui, 3 j ouvrés après l'effet
      const lignes = periodeChargees.filter((o) => o.service === 'ACCUEIL' && o.typeDossier === TYPE_TEST);
      expect(objectifPourDate(lignes, 'ACCUEIL', TYPE_TEST, new Date()).delaiJoursOuvres).toBe(1);
      expect(objectifPourDate(lignes, 'ACCUEIL', TYPE_TEST, futur.valideDu!).delaiJoursOuvres).toBe(3);
    } finally {
      await nettoyage();
    }
  }, 30000);

  it('calendrier de travail : jours fériés actifs consommés par le moteur (week-end + férié exclus)', async () => {
    // Semer un jour férié de test (désactivé après le test — historique conservé)
    const dateFerie = new Date('2027-01-04T00:00:00Z'); // lundi futur, hors données réelles
    await db.jourFerie.upsert({
      where: { date: dateFerie },
      create: { date: dateFerie, libelle: 'Férié test recette KPI', actif: true, creeParId: ADMIN },
      update: { libelle: 'Férié test recette KPI', actif: true },
    });
    const calendrier = await chargerCalendrier();
    expect(calendrier.joursTravailles).toEqual([1, 2, 3, 4, 5]);
    expect(calendrier.minutesParJourOuvre).toBe(480);
    expect(calendrier.joursFeries.has('2027-01-04')).toBe(true);
    // Semaine du 4 janvier 2027 : lundi 2027-01-04 FÉRIÉ → lundi 11:00 →
    // mardi 11:00 locale = lundi 0 + mardi [00:00→11:00] 11/24×480 = 220 min ouvrées
    const moteur = new MoteurJoursOuvres(calendrier);
    const minutes = moteur.minutesOuvreesEntre(
      new Date('2027-01-04T08:00:00Z'), new Date('2027-01-05T08:00:00Z'),
    );
    expect(minutes).toBeCloseTo(220, 0); // lundi férié exclu
    // Désactivation (historique conservé) puis vérification du recalcul
    await db.jourFerie.update({ where: { date: dateFerie }, data: { actif: false } });
    const calendrierSans = await chargerCalendrier();
    expect(calendrierSans.joursFeries.has('2027-01-04')).toBe(false);
  }, 30000);

  it('contrôle médical : étape ouverte puis fermée, visible dans les KPI du service', async () => {
    await db.$transaction((tx) => ouvrirEtapeControleMedical(tx, D2, COL2));
    const ouverte = await db.etapeTraitement.findFirst({ where: { dossierId: D2, service: 'CONTROLE_MEDICAL' } });
    expect(ouverte?.dateFin).toBeNull();
    await db.$transaction((tx) => fermerEtapeControleMedical(tx, D2));
    const fermee = await db.etapeTraitement.findFirst({ where: { dossierId: D2, service: 'CONTROLE_MEDICAL' } });
    expect(fermee?.dateFin).not.toBeNull();
    const periode = { debut: new Date(Date.now() - 24 * 3600 * 1000), fin: new Date(Date.now() + 24 * 3600 * 1000) };
    const etapes = await chargerEtapesPeriode(periode, { societeId: SOC });
    const perf = calculerPerformance(etapes, periode, await chargerObjectifs(), { inclureAnnuel: false });
    const cm = perf.parService.find((s) => s.service === 'CONTROLE_MEDICAL');
    // Workflow REÇU 2026-12 : le dossier D1 passe AUSSI par le contrôle
    // médical dans le test « cycle complet » (RECU → EN_ANALYSE → VALIDE,
    // SERVICE_PAR_STATUT) — deux dossiers clôturés pour le service (D1 + D2).
    expect(cm?.traites).toBe(2);
  }, 30000);

  it('export Excel : cohérence avec le tableau de bord (mêmes chiffres)', async () => {
    const periode = { debut: new Date(Date.now() - 24 * 3600 * 1000), fin: new Date(Date.now() + 24 * 3600 * 1000) };
    const [etapes, objectifs, seuils] = await Promise.all([
      chargerEtapesPeriode(periode, { societeId: SOC }),
      chargerObjectifs(),
      chargerSeuils(),
    ]);
    const perf = calculerPerformance(etapes, periode, objectifs, { inclureAnnuel: false });
    const alertes = calculerAlertes(etapes, periode, objectifs, seuils);
    const buffer = await genererExcelKpi({
      periode: 'Recette', generePar: 'Vitest',
      global: perf, alertes,
    });
    expect(buffer.byteLength).toBeGreaterThan(1000);
    // Relire le classeur : la Synthèse doit porter le MÊME nombre de traités
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);
    const synthese = wb.getWorksheet('Synthèse')!;
    const ligneTraites = synthese.getRow(4); // 1 en-tête + 2 contexte + 1 traités
    expect(ligneTraites.getCell(1).value).toBe('Dossiers traités');
    expect(Number(ligneTraites.getCell(2).value)).toBe(perf.totalTraites);
    const collabs = wb.getWorksheet('Collaborateurs')!;
    expect(collabs.rowCount).toBeGreaterThanOrEqual(1);
  }, 30000);

  it('matrice de permissions (14/12/2026) : KPI scopé par rôle, paramétrage admin seul, externes refusés', () => {
    // Matrice 14/12/2026 : le pare-feu Edge autorise la consultation KPI aux
    // rôles internes — la ROUTE force ensuite le périmètre
    // (resoudrePerimetreKpi : chaque rôle ne voit que son service, ACCUEIL et
    // SANTE sans montants). Source verrouillée : comptes-demo.test.ts.
    expect(matchPermission('/api/kpi/performance', 'GET', 'ACCUEIL').allowed).toBe(true);
    expect(matchPermission('/api/kpi/performance', 'GET', 'TECHNIQUE').allowed).toBe(true);
    expect(matchPermission('/api/kpi/performance', 'GET', 'DIRECTION_GENERALE').allowed).toBe(true);
    expect(matchPermission('/api/kpi/performance', 'GET', 'ADMINISTRATEUR').allowed).toBe(true);
    // Espace personnel : autorisé aux rôles internes, refusé aux rôles externes
    expect(matchPermission('/api/kpi/ma-performance', 'GET', 'ACCUEIL').allowed).toBe(true);
    expect(matchPermission('/api/kpi/ma-performance', 'GET', 'SANTE').allowed).toBe(true);
    expect(matchPermission('/api/kpi/ma-performance', 'GET', 'PORTAIL_CLIENT').allowed).toBe(false);
    // Exports et alertes : rôles internes (scopés), paramétrage : ADMIN seul
    expect(matchPermission('/api/kpi/export', 'GET', 'TECHNIQUE').allowed).toBe(true);
    expect(matchPermission('/api/kpi/objectifs', 'POST', 'ADMINISTRATEUR').allowed).toBe(true);
    expect(matchPermission('/api/kpi/objectifs', 'POST', 'COMPTABILITE').allowed).toBe(false);
    expect(matchPermission('/api/kpi/objectifs', 'POST', 'DIRECTION_GENERALE').allowed).toBe(false);
    // Calendrier de travail (jours ouvrés) : paramétrage réservé à l'ADMINISTRATEUR
    expect(matchPermission('/api/kpi/calendrier', 'GET', 'ADMINISTRATEUR').allowed).toBe(true);
    expect(matchPermission('/api/kpi/calendrier', 'PUT', 'ADMINISTRATEUR').allowed).toBe(true);
    expect(matchPermission('/api/kpi/calendrier', 'POST', 'DIRECTION_GENERALE').allowed).toBe(false);
    expect(matchPermission('/api/kpi/calendrier', 'DELETE', 'ACCUEIL').allowed).toBe(false);
    // Contrôle médical : SANTE autorisé, ACCUEIL refusé
    expect(matchPermission('/api/controle-medical/kpi-int-dossier1', 'POST', 'SANTE').allowed).toBe(true);
    expect(matchPermission('/api/controle-medical/kpi-int-dossier1', 'POST', 'ACCUEIL').allowed).toBe(false);
    // Fiche individuelle (« Voir ») : mêmes rôles internes que la synthèse
    // (le périmètre reste forcé par la route), externes refusés
    expect(matchPermission('/api/kpi/performance/detail', 'GET', 'ADMINISTRATEUR').allowed).toBe(true);
    expect(matchPermission('/api/kpi/performance/detail', 'GET', 'DIRECTION_GENERALE').allowed).toBe(true);
    expect(matchPermission('/api/kpi/performance/detail', 'GET', 'RESPONSABLE_SERVICE').allowed).toBe(true);
    expect(matchPermission('/api/kpi/performance/detail', 'GET', 'ACCUEIL').allowed).toBe(true);
    expect(matchPermission('/api/kpi/performance/detail', 'GET', 'PORTAIL_CLIENT').allowed).toBe(false);
    // default-deny : route non déclarée
    expect(matchPermission('/api/kpi/inexistant', 'GET', 'ADMINISTRATEUR').allowed).toBe(false);
  });
});
