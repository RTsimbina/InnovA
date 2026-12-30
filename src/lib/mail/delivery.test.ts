/**
 * Tests du moteur de livraison — routage administré UNIQUE (30/12/2026).
 * ────────────────────────────────────────────────────────────────────────
 * Le service legacy (Resend, relais SMTP ConfigurationEmail/env) a été
 * RETIRÉ : sans serveur administré actif, le message reste en file
 * (échec temporaire). Couvre :
 *   - chemin vide → échec temporaire, message conservé ;
 *   - erreur de résolution (DB indisponible) → échec temporaire ;
 *   - livraison nominale → verdict porteur du serveur utilisé ;
 *   - bascule secours (échec avant acceptation) + journalisation ;
 *   - remise ambiguë → AUCUNE bascule (anti-doublon).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const messagerieMocks = vi.hoisted(() => ({
  resoudreCheminActif: vi.fn(),
  livrerViaServeur: vi.fn(),
  journaliserEvenement: vi.fn(),
}));

vi.mock('../messagerie/configuration', () => ({
  resoudreCheminActif: messagerieMocks.resoudreCheminActif,
}));

vi.mock('../messagerie/livraison', () => ({
  livrerViaServeur: messagerieMocks.livrerViaServeur,
}));

vi.mock('./journal', () => ({
  journaliserEvenement: messagerieMocks.journaliserEvenement,
}));

import { livrerMessage } from './delivery';
import type { MessageLivraison } from './types';
import type { ServeurSmtp } from '@prisma/client';

function serveur(nom: string, id: string): ServeurSmtp {
  return {
    id,
    nom,
    type: nom.includes('Entreprise') ? 'ENTREPRISE' : 'POSTFIX',
    hote: 'smtp.example.mg',
    port: 587,
    securite: 'STARTTLS',
    utilisateur: 'innovapp',
    motDePasse: null,
    emailExpediteur: 'no-reply@example.mg',
    actif: true,
    statutSante: 'OK',
    derniereVerification: null,
    latenceMs: null,
    verificationsEchouees: 0,
    derniereErreurVerif: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

function message(): MessageLivraison {
  return {
    id: 'courriel-1',
    destinataires: { to: ['dest@example.mg'] },
    sujet: 'Test',
    texte: 'Corps du message',
  };
}

beforeEach(() => {
  messagerieMocks.resoudreCheminActif.mockReset();
  messagerieMocks.livrerViaServeur.mockReset();
  messagerieMocks.journaliserEvenement.mockReset();
});

describe('livrerMessage — routage administré unique (sans chaîne legacy)', () => {
  it('chemin vide (aucun serveur actif) → échec TEMPORAIRE, message conservé en file', async () => {
    messagerieMocks.resoudreCheminActif.mockResolvedValue({ mode: 'PRINCIPAL_SECOURS', chemin: [] });

    const r = await livrerMessage(message());

    expect(r.ok).toBe(false);
    expect(r.temporaire).toBe(true);
    expect(r.erreur).toContain('Aucun serveur SMTP administré actif');
    expect(messagerieMocks.livrerViaServeur).not.toHaveBeenCalled();
  });

  it('erreur de résolution (DB indisponible) → échec TEMPORAIRE, message conservé', async () => {
    messagerieMocks.resoudreCheminActif.mockRejectedValue(new Error('DB down'));

    const r = await livrerMessage(message());

    expect(r.ok).toBe(false);
    expect(r.temporaire).toBe(true);
    expect(r.erreur).toContain('Résolution du chemin de livraison impossible');
    expect(r.erreur).toContain('DB down');
    expect(messagerieMocks.livrerViaServeur).not.toHaveBeenCalled();
  });

  it('livraison nominale via le serveur principal → verdict porteur du serveur', async () => {
    const principal = serveur('Postfix InnovA', 'srv-1');
    messagerieMocks.resoudreCheminActif.mockResolvedValue({ mode: 'POSTFIX', chemin: [principal] });
    messagerieMocks.livrerViaServeur.mockResolvedValue({ ok: true, messageId: '<abc@srv>', serveur: 'Postfix InnovA' });

    const r = await livrerMessage(message());

    expect(r.ok).toBe(true);
    expect(r.messageId).toBe('<abc@srv>');
    expect(r.serveurId).toBe('srv-1');
    expect(r.serveur).toBe('Postfix InnovA');
    expect(messagerieMocks.journaliserEvenement).not.toHaveBeenCalled();
  });

  it('principal indisponible (échec AVANT acceptation) → bascule secours journalisée', async () => {
    const principal = serveur('Postfix InnovA', 'srv-1');
    const secours = serveur('SMTP Entreprise', 'srv-2');
    messagerieMocks.resoudreCheminActif.mockResolvedValue({
      mode: 'PRINCIPAL_SECOURS',
      chemin: [principal, secours],
    });
    messagerieMocks.livrerViaServeur
      .mockResolvedValueOnce({ ok: false, temporaire: true, erreur: 'ECONNREFUSED 10.0.0.1:587' })
      .mockResolvedValueOnce({ ok: true, messageId: '<secours@srv>' });

    const r = await livrerMessage(message());

    expect(r.ok).toBe(true);
    expect(r.serveurId).toBe('srv-2');
    expect(messagerieMocks.livrerViaServeur).toHaveBeenCalledTimes(2);
    expect(messagerieMocks.journaliserEvenement).toHaveBeenCalledTimes(1);
    expect(messagerieMocks.journaliserEvenement).toHaveBeenCalledWith(
      'courriel-1',
      'BASCULE_SECOURS',
      expect.objectContaining({ fournisseur: 'Postfix InnovA' }),
    );
  });

  it('remise AMBIGUË sur le principal → AUCUNE bascule (anti-doublon), verdict INCERTAIN', async () => {
    const principal = serveur('Postfix InnovA', 'srv-1');
    const secours = serveur('SMTP Entreprise', 'srv-2');
    messagerieMocks.resoudreCheminActif.mockResolvedValue({
      mode: 'PRINCIPAL_SECOURS',
      chemin: [principal, secours],
    });
    messagerieMocks.livrerViaServeur.mockResolvedValue({
      ok: false,
      temporaire: true,
      resultatAmbigu: true,
      erreur: 'Connection ended during DATA',
    });

    const r = await livrerMessage(message());

    expect(r.ok).toBe(false);
    expect(r.resultatAmbigu).toBe(true);
    expect(r.serveurId).toBe('srv-1');
    // Ni retransmission sur le secours, ni journalisation de bascule.
    expect(messagerieMocks.livrerViaServeur).toHaveBeenCalledTimes(1);
    expect(messagerieMocks.journaliserEvenement).not.toHaveBeenCalled();
  });
});
