/**
 * routage.test.ts — Tests unitaires du routage messagerie (modules PUR).
 * ────────────────────────────────────────────────────────────────────────────
 * Trois modes de livraison (décision 3), détection des remises ambiguës
 * (anti-doublon), liste des destinataires d'administration et début de
 * journée à Antananarivo (rapports quotidiens).
 */

import { describe, it, expect } from 'vitest';
import { ordonnerChemin, serveurCandidatBascule, lireDestinatairesAdministration } from './configuration';
import { estResultatAmbigu, optionsTransport } from './livraison';
import {
  debutJourneeAntananarivo, MODES_LIVRAISON, ETATS_SANTE,
} from './referentiels';
import type { ServeurSmtp } from '@prisma/client';

function serveur(patch: Partial<ServeurSmtp> & { id: string }): ServeurSmtp {
  return {
    nom: `Serveur ${patch.id}`,
    type: 'POSTFIX',
    hote: 'smtp.innovapp.mg',
    port: 587,
    securite: 'STARTTLS',
    utilisateur: 'innovapp',
    motDePasse: 'chiffre',
    emailExpediteur: 'no-reply@innovapp.mg',
    actif: true,
    statutSante: 'OK',
    derniereVerification: null,
    latenceMs: null,
    verificationsEchouees: 0,
    derniereErreurVerif: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...patch,
  } as ServeurSmtp;
}

// ─── ordonnerChemin — trois modes ────────────────────────────────────────────

describe('ordonnerChemin', () => {
  const postfix = serveur({ id: 'postfix', type: 'POSTFIX' });
  const entreprise = serveur({ id: 'entreprise', type: 'ENTREPRISE' });
  const actifs = new Map([['postfix', postfix], ['entreprise', entreprise]]);

  it('mode POSTFIX : uniquement le serveur de type POSTFIX', () => {
    const chemin = ordonnerChemin(MODES_LIVRAISON.POSTFIX, 'postfix', 'entreprise', actifs, true);
    expect(chemin.map((s) => s.id)).toEqual(['postfix']);
  });

  it('mode ENTREPRISE : uniquement le serveur de type ENTREPRISE', () => {
    const chemin = ordonnerChemin(MODES_LIVRAISON.ENTREPRISE, 'entreprise', 'postfix', actifs, true);
    expect(chemin.map((s) => s.id)).toEqual(['entreprise']);
  });

  it('mode mono-serveur avec un principal du mauvais type : chemin vide (repli legacy)', () => {
    const chemin = ordonnerChemin(MODES_LIVRAISON.POSTFIX, 'entreprise', null, actifs, true);
    expect(chemin).toEqual([]);
  });

  it('mode PRINCIPAL_SECOURS : [principal, secours] quand la bascule est autorisée', () => {
    const chemin = ordonnerChemin(MODES_LIVRAISON.PRINCIPAL_SECOURS, 'postfix', 'entreprise', actifs, true);
    expect(chemin.map((s) => s.id)).toEqual(['postfix', 'entreprise']);
  });

  it('mode PRINCIPAL_SECOURS : principal seul si la bascule automatique est désactivée', () => {
    const chemin = ordonnerChemin(MODES_LIVRAISON.PRINCIPAL_SECOURS, 'postfix', 'entreprise', actifs, false);
    expect(chemin.map((s) => s.id)).toEqual(['postfix']);
  });

  it('mode PRINCIPAL_SECOURS : secours en repli si aucun principal valide', () => {
    const chemin = ordonnerChemin(MODES_LIVRAISON.PRINCIPAL_SECOURS, null, 'entreprise', actifs, true);
    expect(chemin.map((s) => s.id)).toEqual(['entreprise']);
  });

  it('un serveur référencé mais désactivé est ignoré du chemin', () => {
    const inactif = serveur({ id: 'postfix', actif: false });
    const carte = new Map([['postfix', inactif]]);
    const chemin = ordonnerChemin(MODES_LIVRAISON.POSTFIX, 'postfix', null, carte, true);
    expect(chemin).toEqual([]);
  });

  it('une référence inconnue (serveur supprimé) ne casse pas le routage', () => {
    const chemin = ordonnerChemin(MODES_LIVRAISON.PRINCIPAL_SECOURS, 'inconnu', 'entreprise', actifs, true);
    expect(chemin.map((s) => s.id)).toEqual(['entreprise']);
  });
});

// ─── Bascule contrôlée ───────────────────────────────────────────────────────

describe('serveurCandidatBascule', () => {
  it('un serveur INDISPONIBLE est exclu de la bascule', () => {
    const indisponible = serveur({ id: 's1', statutSante: ETATS_SANTE.INDISPONIBLE });
    expect(serveurCandidatBascule(indisponible)).toBe(false);
  });

  it('un serveur jamais vérifié (INCONNU) reste candidat', () => {
    const inconnu = serveur({ id: 's1', statutSante: ETATS_SANTE.INCONNU });
    expect(serveurCandidatBascule(inconnu)).toBe(true);
  });
});

// ─── Anti-doublon : remises ambiguës ─────────────────────────────────────────

describe('estResultatAmbigu', () => {
  it('timeout pendant l\u2019échange → ambigu (le message a pu être accepté)', () => {
    expect(estResultatAmbigu('Connection timeout after 30s during DATA')).toBe(true);
  });

  it('connexion réinitialisée pendant l\u2019échange → ambigu', () => {
    expect(estResultatAmbigu('socket error: ECONNRESET')).toBe(true);
  });

  it('connexion refusée AVANT acceptation → PAS ambigu (bascule sans risque)', () => {
    expect(estResultatAmbigu('connect ECONNREFUSED 1.2.3.4:587')).toBe(false);
  });

  it('échec d\u2019authentification → PAS ambigu', () => {
    expect(estResultatAmbigu('535 Authentication failed')).toBe(false);
  });

  it('échec TLS handshake → PAS ambigu (message jamais soumis)', () => {
    expect(estResultatAmbigu('TLS handshake failed')).toBe(false);
  });

  it('message vide → PAS ambigu', () => {
    expect(estResultatAmbigu('')).toBe(false);
  });
});

// ─── Options de transport (Postfix sans auth ↔ Entreprise avec auth) ─────────

describe('optionsTransport', () => {
  it('relais interne sans authentification : pas d\u2019auth', () => {
    const opts = optionsTransport(serveur({ id: 's1', utilisateur: null }), null);
    expect(opts.auth).toBeUndefined();
    expect(opts.requireTLS).toBe(true);
    expect(opts.secure).toBe(false);
  });

  it('serveur SSL (port 465) : secure true + auth', () => {
    const opts = optionsTransport(serveur({ id: 's1', securite: 'SSL' }), 'motdepasse');
    expect(opts.secure).toBe(true);
    expect(opts.auth).toEqual({ user: 'innovapp', pass: 'motdepasse' });
  });

  it('securite AUCUNE : ignoreTLS', () => {
    const opts = optionsTransport(serveur({ id: 's1', securite: 'AUCUNE' }), null);
    expect(opts.ignoreTLS).toBe(true);
    expect(opts.requireTLS).toBe(false);
  });
});

// ─── Destinataires d'administration ──────────────────────────────────────────

describe('lireDestinatairesAdministration', () => {
  it('parse une liste JSON valide et normalise', () => {
    expect(lireDestinatairesAdministration('["A@Exemple.MG ", "b@exemple.mg"]'))
      .toEqual(['a@exemple.mg', 'b@exemple.mg']);
  });

  it('rejette les valeurs non e-mail et les non-chaînes', () => {
    expect(lireDestinatairesAdministration('["pasunemail", 42, null, "ok@ex.mg"]'))
      .toEqual(['ok@ex.mg']);
  });

  it('JSON invalide → liste vide (jamais d\u2019exception)', () => {
    expect(lireDestinatairesAdministration('{broken')).toEqual([]);
  });
});

// ─── Début de journée Antananarivo (rapports quotidiens) ─────────────────────

describe('debutJourneeAntananarivo', () => {
  it('retourne 00:00 Indian/Antananarivo du jour courant', () => {
    // 2026-12-30 21:30 UTC = 2026-12-31 00:30 à Antananarivo → début = 30/12 21:00 UTC
    const instant = new Date('2026-12-30T21:30:00.000Z');
    const debut = debutJourneeAntananarivo(instant);
    expect(debut.toISOString()).toBe('2026-12-30T21:00:00.000Z');
  });

  it('détermine la journée locale (jamais le jour précédent côté Antananarivo)', () => {
    // 2026-12-30 10:00 UTC = 13:00 à Antananarivo → même journée, début = 27/12 21:00 UTC ? non : 29/12 21:00 UTC
    const instant = new Date('2026-12-30T10:00:00.000Z');
    const debut = debutJourneeAntananarivo(instant);
    expect(debut.toISOString()).toBe('2026-12-29T21:00:00.000Z');
    const heuresEcoulees = (instant.getTime() - debut.getTime()) / 3_600_000;
    expect(heuresEcoulees).toBeGreaterThanOrEqual(0);
    expect(heuresEcoulees).toBeLessThan(24);
  });
});
