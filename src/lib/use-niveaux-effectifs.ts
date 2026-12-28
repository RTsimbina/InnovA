'use client';

/**
 * use-niveaux-effectifs.ts — Chargement et REVALIDATION des niveaux effectifs
 * de l'utilisateur connecté (matrice « Accès & Permissions »).
 * ────────────────────────────────────────────────────────────────────────────
 * GARANTIE VISÉE : « chaque utilisateur suit le niveau d'accès accordé par
 * l'administrateur ». Le serveur applique la matrice à chaque requête
 * (authorize.ts, 4ᵉ étape) ; ce hook fait suivre l'INTERFACE :
 *
 *   1. chargement dès l'authentification (et à chaque changement de vue —
 *      la navigation revalide, délai de perception quasi nul) ;
 *   2. revalidation AU RETOUR DE VISIBILITÉ de l'onglet (l'admin a pu
 *      intervenir pendant que l'onglet était en arrière-plan) ;
 *   3. revalidation PÉRIODIQUE (60 s — filet de sécurité, endpoint léger) ;
 *   4. 401 → session invalidée côté serveur (rôle modifié, compte désactivé,
 *      version de session incrémentée) → callback onSessionPerimee : la coque
 *      force la RECONNEXION (le nouveau rôle est porté par un nouveau jeton) ;
 *   5. échec transitoire (réseau, 5xx) → les niveaux précédents sont
 *      CONSERVÉS (aucun flash ni déconnexion intempestive). Si AUCUN niveau
 *      n'a encore été chargé (échec du premier chargement), dégradation
 *      contrôlée en {} : les menus suivent le rôle seul — comportement de la
 *      coque préservé, jamais d'écran bloquant. À la déconnexion l'état n'est
 *      pas remis à zéro : la coque quitte la page et la prochaine connexion
 *      revalide avant tout rendu significatif.
 *
 * Endpoint : GET /api/permissions/mes-permissions (relit la matrice à chaque
 * appel ; cache serveur TTL 15 s invalidé à l'écriture — voir
 * permissions-utilisateur.ts).
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { NiveauPermission } from './modules-permissionnables';

/** Période de revalidation périodique (filet de sécurité). */
export const DELAI_REVALIDATION_MS = 60_000;

/** Résultat du fetcher : niveaux + surcharges brutes, session invalidée (401)
 *  ou échec transitoire (null). */
type ResultatApi = EtatMatrice | 'SESSION_PERIMEE' | null;

/**
 * Fetcher PUR (aucun setState, testable unitairement) : interroge
 * /api/permissions/mes-permissions et retourne les niveaux, le marqueur
 * « session invalidée » (401) ou null (échec transitoire à ignorer).
 */
export async function chargerNiveauxApi(): Promise<ResultatApi> {
  const reponse = await fetch('/api/permissions/mes-permissions', { cache: 'no-store' });
  if (reponse.status === 401) return 'SESSION_PERIMEE';
  if (!reponse.ok) return null;
  const donnees = (await reponse.json()) as {
    niveaux?: Record<string, NiveauPermission>;
    surcharges?: Record<string, NiveauPermission>;
  };
  // Surcharges brutes (décisions EXPLICITES de l'admin) : la coque les utilise
  // pour étendre la visibilité d'INTERFACE au-delà de la baseline de rôle
  // (filtrerNavigation) — l'héritage seul n'y suffit pas.
  return { niveaux: donnees.niveaux ?? {}, surcharges: donnees.surcharges ?? {} };
}

export interface OptionsNiveauxEffectifs {
  /** L'utilisateur est authentifié (session NextAuth active). */
  authentifie: boolean;
  /** Vue courante de la coque — un changement déclenche une revalidation. */
  vue?: string | null;
  /** Session invalidée côté serveur (401) : forcer la reconnexion. */
  onSessionPerimee?: () => void;
}

export interface ResultatNiveauxEffectifs {
  /** null = pas encore chargé (ou non authentifié) : la coque ne filtre
   *  les menus que par rôle tant que la matrice n'est pas connue. */
  niveaux: Record<string, NiveauPermission> | null;
  /** Surcharges BRUTES enregistrées pour l'utilisateur (décisions explicites
   *  de l'admin) — null tant que la matrice n'est pas connue. */
  surcharges: Record<string, NiveauPermission> | null;
  /** Revalidation manuelle (ex. après une action de l'utilisateur). */
  rafraichir: () => void;
}

/** État interne : niveaux effectifs + surcharges brutes (chargés ensemble). */
interface EtatMatrice {
  niveaux: Record<string, NiveauPermission>;
  surcharges: Record<string, NiveauPermission>;
}

const MATRICE_VIDE: EtatMatrice = { niveaux: {}, surcharges: {} };

export function useNiveauxEffectifs({
  authentifie,
  vue,
  onSessionPerimee,
}: OptionsNiveauxEffectifs): ResultatNiveauxEffectifs {
  const [matrice, setMatrice] = useState<EtatMatrice | null>(null);
  const refCallback = useRef(onSessionPerimee);
  useEffect(() => {
    refCallback.current = onSessionPerimee;
  }, [onSessionPerimee]);

  // Wrapper pour les déclencheurs ÉVÉNEMENTIELS (visibilité, intervalle,
  // revalidation manuelle) — le setState a lieu dans un callback async.
  const charger = useCallback(() => {
    chargerNiveauxApi()
      .then(resultat => {
        if (resultat === 'SESSION_PERIMEE') {
          refCallback.current?.();
          return;
        }
        // Niveaux frais ; échec transitoire → état précédent conservé ;
        // sans aucun chargement abouti → dégradation en {} (menus par rôle
        // seul, jamais d'écran bloquant).
        setMatrice(prev => (resultat ? resultat : (prev ?? MATRICE_VIDE)));
      })
      .catch(() => {
        setMatrice(prev => prev ?? MATRICE_VIDE);
      });
  }, []);

  // 1. Chargement initial (même si l'URL n'a pas encore de ?vue=) puis
  //    revalidation à chaque changement de vue.
  const refVue = useRef<string | null>(vue ?? null);
  const premiereValidation = useRef(true);
  useEffect(() => {
    if (!authentifie) return;
    if (!premiereValidation.current && refVue.current === vue) return;
    premiereValidation.current = false;
    refVue.current = vue ?? null;
    let vivant = true;
    async function recharger() {
      try {
        const resultat = await chargerNiveauxApi();
        if (!vivant) return;
        if (resultat === 'SESSION_PERIMEE') {
          refCallback.current?.();
          return;
        }
        setMatrice(prev => (resultat ? resultat : (prev ?? MATRICE_VIDE)));
      } catch {
        if (vivant) setMatrice(prev => prev ?? MATRICE_VIDE);
      }
    }
    recharger();
    return () => { vivant = false; };
  }, [authentifie, vue]);

  // 2. Revalidation au retour de visibilité de l'onglet.
  useEffect(() => {
    if (!authentifie) return;
    const auRetour = () => {
      if (document.visibilityState === 'visible') charger();
    };
    document.addEventListener('visibilitychange', auRetour);
    return () => document.removeEventListener('visibilitychange', auRetour);
  }, [authentifie, charger]);

  // 3. Revalidation périodique (filet de sécurité).
  useEffect(() => {
    if (!authentifie) return;
    const minuteur = setInterval(charger, DELAI_REVALIDATION_MS);
    return () => clearInterval(minuteur);
  }, [authentifie, charger]);

  return {
    niveaux: matrice?.niveaux ?? null,
    surcharges: matrice?.surcharges ?? null,
    rafraichir: charger,
  };
}
