'use client';

/**
 * Hook référentiels du socle commun TP/RD (refonte 2026-12).
 *
 * Exigences de la spécification couvertes :
 *  - « Recherche dynamique du bénéficiaire » avec assurés principaux ET
 *    ayants droit (l'API /api/assures liste les deux — typeBeneficiaire
 *    ASSURE | CONJOINT | ENFANT, constaté à l'audit) ;
 *  - « Filtrage des assurés et ayants droit selon la société » : le filtre
 *    `societeId` est transmis au serveur (constaté à l'audit — l'API accepte
 *    déjà le paramètre) ;
 *  - « Recherche dans le référentiel des prestataires avec autocomplétion et
 *    vérification de l'existence » (paramètre `search` + actif=true) ;
 *  - « Récupération automatique du souscripteur et du contrat lorsque les
 *    relations existantes le permettent » : /api/contrats (isolation
 *    périmètre côté serveur) permet l'affichage lecture seule du contrat actif.
 *
 * Recherche serveur débouncée (300 ms) — les listes ne sont plus préchargées
 * en 200 entrées fixes : la recherche porte sur tout le référentiel.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AssureOption,
  ContratInfo,
  GestionnaireOption,
  PrestataireOption,
  SocieteOption,
} from './types';

const DELAI_RECHERCHE_MS = 300;

/** Débounce simple — la requête serveur n'est lancée qu'après la pause de frappe. */
function useDebounce(fonction: (...args: string[]) => void, delai = DELAI_RECHERCHE_MS) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fonctionRef = useRef(fonction);
  // La dernière version de la fonction est mémorisée HORS rendu (règle refs).
  useEffect(() => {
    fonctionRef.current = fonction;
  });
  const lancee = useCallback((q: string) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => fonctionRef.current(q), delai);
  }, [delai]);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  return lancee;
}

export function useReferentiels() {
  const [societes, setSocietes] = useState<SocieteOption[]>([]);
  const [gestionnaires, setGestionnaires] = useState<GestionnaireOption[]>([]);
  const [contrats, setContrats] = useState<ContratInfo[]>([]);
  const [assures, setAssures] = useState<AssureOption[]>([]);
  const [prestataires, setPrestataires] = useState<PrestataireOption[]>([]);
  const [chargementAssures, setChargementAssures] = useState(false);
  const [chargementPrestataires, setChargementPrestataires] = useState(false);

  // Société de filtre courante pour les assurés (TP : société choisie d'abord).
  const societeFiltreRef = useRef<string>('');

  // Référentiels stables — chargés une fois (isolation périmètre côté serveur).
  useEffect(() => {
    fetch('/api/dossiers/societes')
      .then(r => (r.ok ? r.json() : []))
      .then(d => setSocietes(Array.isArray(d) ? d : []))
      .catch(() => {});
    fetch('/api/dossiers/gestionnaires?service=ACCUEIL')
      .then(r => (r.ok ? r.json() : []))
      .then(d => setGestionnaires(Array.isArray(d) ? d : []))
      .catch(() => {});
    fetch('/api/contrats')
      .then(r => (r.ok ? r.json() : []))
      .then(d => {
        const liste = Array.isArray(d) ? d : (d.contrats ?? []);
        setContrats(
          liste.map((c: Record<string, unknown>) => ({
            id: String(c.id ?? ''),
            societeId: String(c.societeId ?? ''),
            reference: String(c.reference ?? ''),
            statut: String(c.statut ?? ''),
            dateDebut: String(c.dateDebut ?? ''),
            dateFin: String(c.dateFin ?? ''),
          }))
        );
      })
      .catch(() => {});
  }, []);

  const chercherAssures = useCallback(async (requette: string) => {
    setChargementAssures(true);
    try {
      const params = new URLSearchParams({ search: requette, limit: '20' });
      if (societeFiltreRef.current) params.set('societeId', societeFiltreRef.current);
      const res = await fetch(`/api/assures?${params.toString()}`);
      const data = res.ok ? await res.json() : { assures: [] };
      setAssures((data.assures ?? []) as AssureOption[]);
    } catch {
      setAssures([]);
    } finally {
      setChargementAssures(false);
    }
  }, []);

  // ─── TP : société choisie d'abord → filtre serveur + premier chargement ────
  function definirSocieteFiltreAssures(societeId: string) {
    societeFiltreRef.current = societeId;
    // Chargement initial des bénéficiaires de la société (recherche vide).
    chercherAssures('');
  }

  const chercherAssuresDebounce = useDebounce(chercherAssures);

  // ─── Prestataires : recherche serveur débouncée (actifs du référentiel) ───
  const chercherPrestataires = useCallback(async (requette: string) => {
    setChargementPrestataires(true);
    try {
      const params = new URLSearchParams({ search: requette, actif: 'true', limit: '20' });
      const res = await fetch(`/api/prestataires?${params.toString()}`);
      const data = res.ok ? await res.json() : { prestataires: [] };
      setPrestataires((data.prestataires ?? []) as PrestataireOption[]);
    } catch {
      setPrestataires([]);
    } finally {
      setChargementPrestataires(false);
    }
  }, []);
  const chercherPrestatairesDebounce = useDebounce(chercherPrestataires);

  return {
    // référentiels stables
    societes,
    gestionnaires,
    contrats,
    // recherches débouncées
    assures,
    chargementAssures,
    chercherAssuresDebounce,
    chercherAssures, // chargement immédiat (changement de société)
    definirSocieteFiltreAssures,
    prestataires,
    chargementPrestataires,
    chercherPrestatairesDebounce,
  };
}

export type ReferentielsDossier = ReturnType<typeof useReferentiels>;
