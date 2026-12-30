'use client';

/**
 * Socle commun TP/RD — calcul automatique du ticket modérateur (comportement
 * conservé de l'ancien formulaire : appel debouncé à /api/technique/baremes,
 * normalisation défensive de la réponse, annulation des déclenchements en
 * série). Extrait en hook réutilisable par les DEUX formulaires refondus —
 * aucune duplication.
 *
 * Garde de la spécification : la carte ne présente QUE l'estimation
 * d'inscription (barème + plafond) ; elle ne mélange jamais montant demandé /
 * retenu / validé / payé (les étapes ultérieures du workflow restent seules
 * habilitées à poser ces montants).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { getParentType } from '@/lib/prestations';
import type { CalculResult } from '../form-calcul-types';

const DELAI_CALCUL_MS = 500;

export interface ParamsCalcul {
  societeId: string;
  typeDossier: string;
  montantReclame: number | null; // montant parse — null si invalide
  assureId?: string;
  prestataireId?: string;
}

export function useCalculBareme({ societeId, typeDossier, montantReclame, assureId, prestataireId }: ParamsCalcul) {
  const [calculResult, setCalculResult] = useState<CalculResult | null>(null);
  const [calculLoading, setCalculLoading] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const actifRef = useRef<AbortController | null>(null);

  const fetchCalcul = useCallback(async () => {
    actifRef.current?.abort();
    const controleur = new AbortController();
    actifRef.current = controleur;
    setCalculLoading(true);
    try {
      const body: Record<string, unknown> = {
        societeId,
        prestation: getParentType(typeDossier),
        montantReclame,
      };
      if (assureId) body.assureId = assureId;
      if (prestataireId) body.prestataireId = prestataireId;
      const res = await fetch('/api/technique/baremes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controleur.signal,
      });
      if (!res.ok) {
        setCalculResult(null);
        return;
      }
      const data = await res.json();
      if (data && typeof data === 'object' && 'bareme' in data && 'calcul' in data) {
        setCalculResult(data as CalculResult);
      } else {
        if (data?.erreur) console.warn('[FORM] calcul barème refusé :', data.erreur);
        setCalculResult(null);
      }
    } catch {
      // Abandon ou erreur réseau : aucune carte (silence volontaire).
      if (!controleur.signal.aborted) setCalculResult(null);
    } finally {
      if (!controleur.signal.aborted) setCalculLoading(false);
    }
  }, [societeId, typeDossier, montantReclame, assureId, prestataireId]);

  useEffect(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    if (!societeId || !typeDossier || montantReclame === null || montantReclame <= 0) {
      setCalculResult(null);
      return;
    }
    timerRef.current = setTimeout(fetchCalcul, DELAI_CALCUL_MS);
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [societeId, typeDossier, montantReclame, fetchCalcul]);

  useEffect(() => () => actifRef.current?.abort(), []);

  return { calculResult, calculLoading };
}
