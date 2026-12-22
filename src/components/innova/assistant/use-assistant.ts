'use client';

/**
 * Hook de l'assistant IA (P2 extrait du monolithe, étendu « vue intelligente ») :
 *  - chargement du catalogue du rôle (questions + options filtrées serveur) ;
 *  - chargement des SUGGESTIONS du profil (FAQ, activités, alertes, rapports)
 *    depuis /api/assistant/suggestions — calculées côté serveur à partir des
 *    données réelles, rafraîchies automatiquement (60 s + retour d'onglet) ;
 *  - conversation persistée en sessionStorage (historique par rôle, bouton
 *    « nouvelle conversation ») ;
 *  - envoi d'une question (barre de paramètres) OU d'une suggestion cliquable
 *    (exécution directe quand aucun paramètre requis ne manque).
 * Les réponses sont calculées depuis la base, sans service d'IA externe.
 */
import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import type { AssistantResult } from '@/lib/assistant/types';
import type { CatalogueResponse, Message, QuestionPublique, SuggestionCarte, SuggestionsResponse } from './types';

const INTERVALLE_RAFRAICHISSEMENT_MS = 60_000;

/** Clé d'historique par rôle : la conversation ne traverse pas les comptes. */
const cleHistorique = (role: string) => `assistant-conversation-${role}`;

export function useAssistant() {
  const [catalogue, setCatalogue] = useState<CatalogueResponse | null>(null);
  const [chargement, setChargement] = useState(true);
  const [erreur, setErreur] = useState('');
  const [messages, setMessages] = useState<Message[]>([]);
  const [questionActive, setQuestionActive] = useState<QuestionPublique | null>(null);
  const [parametres, setParametres] = useState<Record<string, string>>({});
  const [enCours, setEnCours] = useState(false);
  const [recherche, setRecherche] = useState('');
  const [suggestions, setSuggestions] = useState<SuggestionsResponse | null>(null);
  const [chargementSuggestions, setChargementSuggestions] = useState(true);
  const restaurationEnCours = useRef(false);

  const messageBienvenue = useCallback((data: CatalogueResponse, nom?: string, roleLabel?: string): Message => ({
    id: 'bienvenue',
    role: 'assistant',
    texte:
      `Bonjour${nom ? ` ${nom}` : ''} ! Je suis votre assistant${roleLabel ? ` ${roleLabel.toLowerCase()}` : ''}. ` +
      `Choisissez une question ou cliquez sur une suggestion : je réponds directement à partir des données ` +
      `de la plateforme, en respectant strictement votre rôle et votre périmètre. (${data.total} questions disponibles)`,
  }), []);

  // ─── Catalogue du rôle + restauration de l'historique ──────────────────────
  useEffect(() => {
    (async () => {
      try {
        const res = await fetch('/api/assistant');
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          setErreur(data.erreur || 'Impossible de charger l\u2019assistant.');
          return;
        }
        const data: CatalogueResponse = await res.json();
        setCatalogue(data);
        // Historique de conversation (sessionStorage, clé par rôle) : la
        // conversation survit aux changements de vue du même onglet sans
        // jamais traverser les comptes ni les rôles.
        try {
          const brut = sessionStorage.getItem(cleHistorique(data.role));
          const parse = brut ? (JSON.parse(brut) as Message[]) : null;
          if (parse && Array.isArray(parse) && parse.length > 0) {
            restaurationEnCours.current = true;
            setMessages(parse);
            return;
          }
        } catch {
          /* historique illisible → conversation neuve */
        }
        setMessages([messageBienvenue(data)]);
      } catch {
        setErreur('Erreur réseau lors du chargement de l\u2019assistant.');
      } finally {
        setChargement(false);
      }
    })();
  }, [messageBienvenue]);

  // ─── Persistance de la conversation (sessionStorage) ───────────────────────
  useEffect(() => {
    if (!catalogue) return;
    if (restaurationEnCours.current) {
      restaurationEnCours.current = false; // ne pas réécrire l'état restauré
      return;
    }
    try {
      sessionStorage.setItem(cleHistorique(catalogue.role), JSON.stringify(messages.slice(-40)));
    } catch {
      /* quota/sessionStorage indisponible : l'historique reste en mémoire */
    }
  }, [messages, catalogue]);

  // ─── Suggestions du profil (données réelles, calculées serveur) ────────────
  const chargerSuggestions = useCallback(async (silencieux = false) => {
    if (!silencieux) setChargementSuggestions(true);
    try {
      const res = await fetch('/api/assistant/suggestions');
      if (!res.ok) return; // silencieux : la vue reste utilisable sans suggestions
      setSuggestions(await res.json());
    } catch {
      /* réseau indisponible : on conserve les suggestions précédentes */
    } finally {
      setChargementSuggestions(false);
    }
  }, []);

  useEffect(() => {
    chargerSuggestions();
    // Mise à jour automatique : périodique + au retour sur l'onglet visible
    const intervalle = setInterval(() => chargerSuggestions(true), INTERVALLE_RAFRAICHISSEMENT_MS);
    const auRetour = () => {
      if (document.visibilityState === 'visible') chargerSuggestions(true);
    };
    document.addEventListener('visibilitychange', auRetour);
    return () => {
      clearInterval(intervalle);
      document.removeEventListener('visibilitychange', auRetour);
    };
  }, [chargerSuggestions]);

  const categories = useMemo(() => {
    if (!catalogue) return [];
    const filtree = recherche.trim()
      ? catalogue.questions.filter((q) =>
          q.question.toLowerCase().includes(recherche.trim().toLowerCase()) ||
          q.categorie.toLowerCase().includes(recherche.trim().toLowerCase()))
      : catalogue.questions;
    const map = new Map<string, QuestionPublique[]>();
    for (const q of filtree) {
      const list = map.get(q.categorie) ?? [];
      list.push(q);
      map.set(q.categorie, list);
    }
    return [...map.entries()];
  }, [catalogue, recherche]);

  const choisirQuestion = useCallback((q: QuestionPublique) => {
    setQuestionActive(q);
    setParametres({});
  }, []);

  const fermerQuestion = useCallback(() => {
    setQuestionActive(null);
    setParametres({});
  }, []);

  const changerParametre = useCallback((cle: string, valeur: string) => {
    setParametres((prev) => ({ ...prev, [cle]: valeur }));
  }, []);

  // ─── Exécution d'une question (barre OU suggestion cliquable) ──────────────
  const poserQuestion = useCallback(async (questionDirecte?: QuestionPublique, paramsDirects?: Record<string, string>) => {
    const question = questionDirecte ?? questionActive;
    const params = paramsDirects ?? parametres;
    if (!question || enCours) return;
    for (const p of question.params) {
      if (p.required && !params[p.key]?.trim()) {
        return; // le bouton est désactivé mais double sécurité
      }
    }
    const corps: Record<string, string> = {};
    for (const p of question.params) {
      const val = params[p.key];
      if (val) corps[p.key] = val;
    }

    const idUser = `u-${Date.now()}`;
    const idBot = `b-${Date.now()}`;
    setMessages((prev) => [
      ...prev,
      { id: idUser, role: 'user', texte: question.question },
    ]);
    setEnCours(true);
    try {
      const res = await fetch('/api/assistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ questionId: question.id, params: corps }),
      });
      const data = await res.json();
      if (!res.ok) {
        setMessages((prev) => [...prev, { id: idBot, role: 'assistant', erreur: data.erreur || 'Erreur lors du traitement de la question.' }]);
      } else {
        setMessages((prev) => [...prev, { id: idBot, role: 'assistant', resultat: data as AssistantResult }]);
      }
    } catch {
      setMessages((prev) => [...prev, { id: idBot, role: 'assistant', erreur: 'Erreur réseau. Veuillez réessayer.' }]);
    } finally {
      setEnCours(false);
    }
  }, [questionActive, parametres, enCours]);

  /**
   * Suggestion cliquable : exécution directe quand aucun paramètre requis
   * ne manque, sinon ouverture de la barre de paramètres préremplie.
   */
  const poserSuggestion = useCallback((s: SuggestionCarte) => {
    const q = catalogue?.questions.find((x) => x.id === s.questionId);
    if (!q) return; // jamais d'exécution hors catalogue
    const params = { ...(s.params ?? {}) };
    const manquants = q.params.filter((p) => p.required && !params[p.key]?.trim());
    if (manquants.length === 0) {
      void poserQuestion(q, params);
    } else {
      setQuestionActive(q);
      setParametres(params);
    }
  }, [catalogue, poserQuestion]);

  /** Nouvelle conversation : efface l'historique (session + état). */
  const nouvelleConversation = useCallback(() => {
    setQuestionActive(null);
    setParametres({});
    if (catalogue) {
      try { sessionStorage.removeItem(cleHistorique(catalogue.role)); } catch { /* noop */ }
      setMessages([messageBienvenue(catalogue, suggestions?.nom, suggestions?.roleLabel)]);
    }
  }, [catalogue, messageBienvenue, suggestions?.nom, suggestions?.roleLabel]);

  const requisComplets =
    !!questionActive &&
    questionActive.params.filter((p) => p.required).every((p) => parametres[p.key]?.trim());

  return {
    catalogue, chargement, erreur,
    messages, questionActive, parametres, enCours,
    recherche, setRecherche,
    categories, choisirQuestion, fermerQuestion,
    changerParametre, poserQuestion, poserSuggestion, requisComplets,
    suggestions, chargementSuggestions, chargerSuggestions, nouvelleConversation,
  };
}
