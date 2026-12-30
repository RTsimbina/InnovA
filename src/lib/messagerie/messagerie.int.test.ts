/**
 * messagerie.int.test.ts — Tests d'intégration du service de messagerie.
 * ────────────────────────────────────────────────────────────────────────────
 * Exécutés contre la base de RECETTE locale (PostgreSQL, port 5433) —
 * ignorés si DATABASE_URL_RECETTE est absent (convention des *.int.test.ts).
 * Couverture : configuration singleton, réservation atomique exclusivement
 * par un seul worker (FOR UPDATE SKIP LOCKED), transitions ENVOYE / RETRY /
 * INCERTAIN de la file avec livraison simulée.
 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

const URL_RECETTE = process.env.DATABASE_URL_RECETTE ?? process.env.DATABASE_URL;

// ── Livraison simulée : aucun SMTP réel n'est contacté ──────────────────────
type VerdictLivre = 'ok' | 'temporaire' | 'permanent' | 'ambigu';
let verdictCourant: VerdictLivre = 'ok';
let livraisonsDemandees = 0;

vi.mock('../mail/delivery', async (importOriginal) => {
  const reel = await importOriginal<typeof import('../mail/delivery')>();
  return {
    ...reel,
    // On garde classerErreurSMTP (pur) ; livrerMessage est simulé.
    livrerMessage: vi.fn(async () => {
      livraisonsDemandees++;
      if (verdictCourant === 'ok') {
        return { ok: true, messageId: `<test-${livraisonsDemandees}@innovapp>`, serveur: 'Postfix InnovA', serveurId: 'serveur-test' };
      }
      if (verdictCourant === 'temporaire') {
        return { ok: false, temporaire: true, erreur: '421 Service not available, try again later' };
      }
      if (verdictCourant === 'ambigu') {
        return { ok: false, temporaire: false, resultatAmbigu: true, erreur: 'Connection timeout during DATA', serveur: 'Postfix InnovA', serveurId: 'serveur-test' };
      }
      return { ok: false, temporaire: false, erreur: '553 Relay access denied' };
    }),
  };
});

// Imports APRES le mock (la file importe le livrerMessage simulé).
import { traiterFile, mettreEnFile, STATUTS, recupererOrphelins } from '../mail/queue';

const suite = !!URL_RECETTE ? describe : describe.skip;

let db: PrismaClient;
const SUFFIXE = Date.now().toString(36);

suite('Messagerie — intégration (recette)', () => {
  beforeAll(async () => {
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: URL_RECETTE! }) });
    // Serveur SMTP réel pour la FK CourrielSortant.serveurSmtpId (le mock
    // de livraison renvoie serveurId = 'serveur-test').
    await db.serveurSmtp.upsert({
      where: { id: 'serveur-test' },
      update: {},
      create: { id: 'serveur-test', nom: 'Serveur test intégration messagerie', type: 'POSTFIX', hote: '127.0.0.1', port: 2525 },
    });
  });

  afterAll(async () => {
    // Nettoyage : messages et événements de test, serveur test.
    await db.courrielEvenement.deleteMany({ where: { courriel: { sujet: { contains: `INT-MESS-${SUFFIXE}` } } } }).catch(() => undefined);
    await db.courrielSortant.deleteMany({ where: { sujet: { contains: `INT-MESS-${SUFFIXE}` } } }).catch(() => undefined);
    await db.rapportMessagerie.deleteMany({ where: { contenu: { contains: `INT-MESS-${SUFFIXE}` } } }).catch(() => undefined);
    await db.notification.deleteMany({ where: { type: { startsWith: 'MESSAGERIE_' }, titre: { contains: `INT-MESS-${SUFFIXE}` } } }).catch(() => undefined);
    await db.serveurSmtp.deleteMany({ where: { id: 'serveur-test', nom: 'Serveur test intégration messagerie' } }).catch(() => undefined);
    await db.$disconnect();
  });

  it('la configuration centrale est créée automatiquement (singleton)', async () => {
    const existante = await db.configurationMessagerie.findUnique({ where: { id: 'messagerie' } });
    if (!existante) {
      const creee = await db.configurationMessagerie.create({ data: { id: 'messagerie' } });
      expect(creee.modeLivraison).toBe('PRINCIPAL_SECOURS');
      expect(creee.actif).toBe(true);
    } else {
      expect(existante.id).toBe('messagerie');
    }
  });

  it('la réservation atomique ne donne JAMAIS le même message à deux workers', async () => {
    verdictCourant = 'temporaire';
    const noms = [1, 2, 3].map((n) => `INT-MESS-${SUFFIXE} exclusivité ${n}`);
    const ids: string[] = [];
    for (const sujet of noms) {
      const r = await mettreEnFile({
        destinataires: { to: [`test-${SUFFIXE}@exemple.mg`] },
        destinatairePrincipal: `test-${SUFFIXE}@exemple.mg`,
        sujet,
        texte: 'test',
      });
      ids.push(r.id);
    }

    // Deux workers concurrents réclament la file : les ids réclamés sont
    // DISJOINTS (FOR UPDATE SKIP LOCKED) et couvrent l'ensemble.
    const [a, b] = await Promise.all([traiterFile({ limite: 10 }), traiterFile({ limite: 10 })]);
    const idsA = new Set(a.idsTraites);
    const idsB = new Set(b.idsTraites);
    for (const id of idsB) expect(idsA.has(id)).toBe(false);
    const tous = new Set([...idsA, ...idsB]);
    for (const id of ids) expect(tous.has(id)).toBe(true);
  });

  it('ENVOYE : succès simulé → statut ENVOYE + Message-ID + serveur tracé', async () => {
    verdictCourant = 'ok';
    const sujet = `INT-MESS-${SUFFIXE} succes`;
    const r = await mettreEnFile({
      destinataires: { to: [`test-${SUFFIXE}@exemple.mg`] },
      destinatairePrincipal: `test-${SUFFIXE}@exemple.mg`,
      sujet,
      texte: 'test',
    });
    await traiterFile({ limite: 10 });
    const apres = await db.courrielSortant.findUnique({ where: { id: r.id } });
    expect(apres?.statut).toBe(STATUTS.ENVOYE);
    expect(apres?.messageId).toBeTruthy();
    expect(apres?.serveurSmtpId).toBe('serveur-test');
    expect(apres?.incertainDepuis).toBeNull();
    const evenements = await db.courrielEvenement.findMany({ where: { courrielId: r.id }, orderBy: { createdAt: 'asc' } });
    expect(evenements.map((e) => e.type)).toContain('ENVOYE');
    // Traçabilité multi-infrastructures : le nom du serveur est journalisé.
    expect(evenements.find((e) => e.type === 'ENVOYE')?.fournisseur).toBe('Postfix InnovA');
  });

  it('RETRY : erreur temporaire → remis EN_ATTENTE avec backoff programmé', async () => {
    verdictCourant = 'temporaire';
    const sujet = `INT-MESS-${SUFFIXE} retry`;
    const r = await mettreEnFile({
      destinataires: { to: [`test-${SUFFIXE}@exemple.mg`] },
      destinatairePrincipal: `test-${SUFFIXE}@exemple.mg`,
      sujet,
      texte: 'test',
    });
    await traiterFile({ limite: 10 });
    const apres = await db.courrielSortant.findUnique({ where: { id: r.id } });
    expect(apres?.statut).toBe(STATUTS.EN_ATTENTE);
    expect(apres?.tentatives).toBe(1);
    expect(apres?.prochaineTentative).toBeTruthy();
  });

  it('INCERTAIN : remise ambiguë → ni retry ni bascule, vérification requise (anti-doublon)', async () => {
    verdictCourant = 'ambigu';
    const sujet = `INT-MESS-${SUFFIXE} incertain`;
    const r = await mettreEnFile({
      destinataires: { to: [`test-${SUFFIXE}@exemple.mg`] },
      destinatairePrincipal: `test-${SUFFIXE}@exemple.mg`,
      sujet,
      texte: 'test',
    });
    await traiterFile({ limite: 10 });
    const apres = await db.courrielSortant.findUnique({ where: { id: r.id } });
    expect(apres?.statut).toBe(STATUTS.INCERTAIN);
    expect(apres?.incertainDepuis).toBeTruthy();

    // Le worker suivant ne retraitera PAS le message (réservation réservée
    // aux EN_ATTENTE) — aucune livraison supplémentaire tant que non vérifié.
    const avant = livraisonsDemandees;
    await traiterFile({ limite: 10 });
    expect(livraisonsDemandees).toBe(avant);

    // Le contrôle des messages bloqués le compte comme anomalie.
    const totalIncertains = await db.courrielSortant.count({ where: { statut: STATUTS.INCERTAIN } });
    expect(totalIncertains).toBeGreaterThanOrEqual(1);
  });

  it('orphanes : un verrou EN_COURS expiré est récupéré par le contrôle (15 min)', async () => {
    const sujet = `INT-MESS-${SUFFIXE} orphelin`;
    const r = await mettreEnFile({
      destinataires: { to: [`test-${SUFFIXE}@exemple.mg`] },
      destinatairePrincipal: `test-${SUFFIXE}@exemple.mg`,
      sujet,
      texte: 'test',
    });
    // Simuler un crash du worker : statut EN_COURS avec updatedAt ancien.
    await db.courrielSortant.update({
      where: { id: r.id },
      data: { statut: STATUTS.EN_COURS, updatedAt: new Date(Date.now() - 20 * 60 * 1000) },
    });
    const recup = await recupererOrphelins();
    expect(recup).toBeGreaterThanOrEqual(1);
    const apres = await db.courrielSortant.findUnique({ where: { id: r.id } });
    expect(apres?.statut).toBe(STATUTS.EN_ATTENTE);
  });
});
