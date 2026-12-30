'use client';

/**
 * Socle commun TP/RD (refonte 2026-12) — recherche avec autocomplétion dans
 * les référentiels (assurés/ayants droit, prestataires).
 *
 * Exigences de la spécification couvertes :
 *  - « Utiliser des listes déroulantes avec recherche et autocomplétion pour
 *    les référentiels (sociétés, assurés, prestataires) » ;
 *  - « Afficher les assurés principaux et ayants droit correspondants » :
 *    chaque option porte un `sousTitre` (type de bénéficiaire, matricule,
 *    type de prestataire) rendu dans la liste ;
 *  - « Recherche dynamique du bénéficiaire » : filtrage local instantané et,
 *    quand `onRecherche` est fourni, délégation de la requête au parent
 *    (recherche serveur débouncée — /api/assures et /api/prestataires portent
 *    déjà un paramètre `search`, constaté à l'audit).
 *
 * Composant volontairement SANS nouvelle dépendance : pattern ARIA combobox
 * implémenté en React pur (le design system existant n'offre pas de liste
 * filtrable — l'alternative Radix Select ne permet pas la frappe libre).
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Loader2, Search, X } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface OptionRecherche {
  id: string;
  label: string;
  /** Détail secondaire (matricule, type de bénéficiaire, société…). */
  sousTitre?: string;
  /** Fiche inactive : visible mais explicitement marquée (contrôle serveur en doublon). */
  inactif?: boolean;
  /** Donnée complémentaire indexée dans la recherche locale. */
  extra?: string;
}

export interface RechercheEntiteProps {
  id?: string;
  placeholder?: string;
  /** Option sélectionnée (id) — affiche son libellé dans le champ fermé. */
  valeur: string;
  /** Sélection explicite (null = désélection, possible via bouton ×). */
  onSelect: (option: OptionRecherche | null) => void;
  /** Options disponibles (résultats serveur ou référentiel déjà chargé). */
  options: OptionRecherche[];
  /** Requête de recherche déléguée au parent (recherche serveur débouncée). */
  onRecherche?: (query: string) => void;
  chargement?: boolean;
  /** Message affiché quand aucun résultat ne correspond. */
  aucunResultat?: string;
  erreur?: string | null;
  /** Champ obligatoire (renseigne aria-required et la garde de validation). */
  requis?: boolean;
  testid?: string;
}

export default function RechercheEntite({
  id,
  placeholder = 'Rechercher…',
  valeur,
  onSelect,
  options,
  onRecherche,
  chargement,
  aucunResultat = 'Aucun résultat — vérifier l\'orthographe ou compléter le référentiel.',
  erreur,
  requis,
  testid,
}: RechercheEntiteProps) {
  const [ouvert, setOuvert] = useState(false);
  const [requete, setRequete] = useState('');
  const [indexActif, setIndexActif] = useState(0);
  // Libellé de la sélection mémorisé en ÉTAT (pas en ref — règle refs) : il
  // reste affiché quand la liste d'options change après une recherche serveur.
  const [libelleSelection, setLibelleSelection] = useState('');
  const conteneurRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const selectionnee = useMemo(() => options.find(o => o.id === valeur) ?? null, [options, valeur]);

  const resultats = useMemo(() => {
    const q = requete.trim().toLowerCase();
    if (!q) return options;
    return options.filter(o =>
      o.label.toLowerCase().includes(q) ||
      (o.sousTitre ?? '').toLowerCase().includes(q) ||
      (o.extra ?? '').toLowerCase().includes(q)
    );
  }, [options, requete]);

  // Fermeture au clic extérieur (pattern combobox).
  useEffect(() => {
    if (!ouvert) return;
    const fermer = (e: MouseEvent) => {
      if (!conteneurRef.current?.contains(e.target as Node)) setOuvert(false);
    };
    document.addEventListener('mousedown', fermer);
    return () => document.removeEventListener('mousedown', fermer);
  }, [ouvert]);

  // Requête serveur déléguée (le parent debounce) — uniquement ouvert.
  useEffect(() => {
    if (ouvert && onRecherche) onRecherche(requete);
  }, [requete, ouvert, onRecherche]);

  function choisir(option: OptionRecherche) {
    onSelect(option);
    setLibelleSelection(option.label);
    setRequete('');
    setOuvert(false);
    inputRef.current?.blur();
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setOuvert(true);
      setIndexActif(i => Math.min(i + 1, resultats.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setIndexActif(i => Math.max(i - 1, 0));
    } else if (e.key === 'Enter') {
      if (ouvert && resultats[indexActif]) {
        e.preventDefault();
        choisir(resultats[indexActif]);
      }
    } else if (e.key === 'Escape') {
      setOuvert(false);
    }
  }

  const affiche = ouvert
    ? requete
    : (selectionnee?.label || libelleSelection || '');

  return (
    <div ref={conteneurRef} className="relative">
      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground" aria-hidden="true" />
        <input
          ref={inputRef}
          id={id}
          role="combobox"
          aria-expanded={ouvert}
          aria-controls={ouvert ? `${id ?? 'recherche'}-liste` : undefined}
          aria-autocomplete="list"
          aria-required={requis || undefined}
          aria-invalid={erreur ? true : undefined}
          data-testid={testid}
          className="flex h-9 w-full rounded-xl border border-input bg-transparent pl-8 pr-14 py-1 text-sm shadow-xs transition-[color,box-shadow] outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] aria-invalid:border-red-500"
          value={affiche}
          placeholder={placeholder}
          onChange={e => {
            setRequete(e.target.value);
            setOuvert(true);
            setIndexActif(0);
          }}
          onFocus={() => setOuvert(true)}
          onKeyDown={onKeyDown}
        />
        <div className="absolute right-1.5 top-1/2 -translate-y-1/2 flex items-center gap-0.5">
          {chargement && <Loader2 className="size-3.5 animate-spin text-brand-600" aria-label="Recherche en cours" />}
          {valeur && !ouvert && (
            <button
              type="button"
              className="rounded p-1 text-muted-foreground hover:text-foreground"
              aria-label="Effacer la sélection"
              onClick={() => { onSelect(null); setRequete(''); }}
            >
              <X className="size-3.5" />
            </button>
          )}
          <button
            type="button"
            tabIndex={-1}
            className="rounded p-1 text-muted-foreground hover:text-foreground"
            aria-label={ouvert ? 'Fermer la liste' : 'Ouvrir la liste'}
            onClick={() => { setOuvert(o => !o); inputRef.current?.focus(); }}
          >
            <ChevronDown className={cn('size-3.5 transition-transform', ouvert && 'rotate-180')} />
          </button>
        </div>
      </div>

      {ouvert && (
        <ul
          id={`${id ?? 'recherche'}-liste`}
          role="listbox"
          className="absolute z-40 mt-1 max-h-60 w-full overflow-y-auto rounded-xl border bg-popover text-popover-foreground shadow-md"
        >
          {resultats.length === 0 && !chargement && (
            <li className="px-3 py-2 text-xs text-muted-foreground" role="option" aria-selected={false} aria-disabled>
              {aucunResultat}
            </li>
          )}
          {resultats.map((option, i) => (
            <li key={option.id} role="option" aria-selected={option.id === valeur}>
              <button
                type="button"
                className={cn(
                  'w-full px-3 py-2 text-left text-sm transition-colors',
                  i === indexActif ? 'bg-accent' : 'hover:bg-accent',
                  option.id === valeur && 'bg-brand-50 dark:bg-brand-950/30'
                )}
                onMouseEnter={() => setIndexActif(i)}
                onMouseDown={e => e.preventDefault()}
                onClick={() => choisir(option)}
              >
                <span className="flex flex-col">
                  <span className="font-medium text-foreground truncate">
                    {option.label}
                    {option.inactif && (
                      <span className="ml-2 rounded-full border border-amber-300 bg-amber-50 px-1.5 py-px text-[10px] font-semibold text-amber-700 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
                        Inactif
                      </span>
                    )}
                  </span>
                  {option.sousTitre && (
                    <span className="text-xs text-muted-foreground truncate">{option.sousTitre}</span>
                  )}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
