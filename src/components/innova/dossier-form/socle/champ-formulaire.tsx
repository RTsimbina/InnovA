'use client';

/**
 * Socle commun TP/RD (refonte 2026-12) — champ de formulaire unifié.
 *
 * Exigences de la spécification couvertes :
 *  - « Distinguer visuellement les champs obligatoires et facultatifs » :
 *    astérisque rouge pour les obligatoires, mention « facultatif » sinon ;
 *  - « Afficher les messages d'erreur directement sous le champ concerné » :
 *    `erreur` est rendu sous le champ, avec aria-invalid pour l'accessibilité ;
 *  - « Réduire les textes d'aide permanents » : `aide` est optionnel, court,
 *    et réservé aux champs qui en ont réellement besoin (le détail des
 *    contrôles appliqués vit dans la validation, pas dans l'UI) ;
 *  - « Unifier la hauteur des champs » : les contrôles passés en enfant
 *    utilisent la hauteur standard du design system (h-9 Input/select).
 */
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export interface ChampFormulaireProps {
  /** Libellé du champ (ne coupe pas : largeur de colonne dédiée). */
  label: string;
  /** Champ obligatoire → astérisque visible + légende commune du formulaire. */
  requis?: boolean;
  /** Marquage explicite « facultatif » (en complément de l'absence d'astérisque). */
  facultatif?: boolean;
  /** Message d'erreur de validation, rendu sous le champ. */
  erreur?: string | null;
  /** Aide courte et permanente (rare — réservée aux règles non évidentes). */
  aide?: string;
  id?: string;
  className?: string;
  children: ReactNode;
}

export default function ChampFormulaire({
  label,
  requis,
  facultatif,
  erreur,
  aide,
  id,
  className,
  children,
}: ChampFormulaireProps) {
  const idChamp = id ?? `champ-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
  return (
    <div className={cn('space-y-1.5 min-w-0', className)}>
      <label htmlFor={idChamp} className="flex items-baseline gap-1 text-sm font-medium text-foreground leading-tight">
        <span className="min-w-0">{label}</span>
        {requis && (
          <span className="text-red-600 dark:text-red-400 shrink-0" aria-hidden="true" title="Champ obligatoire">
            *
          </span>
        )}
        {facultatif && !requis && (
          <span className="text-xs font-normal text-muted-foreground shrink-0">(facultatif)</span>
        )}
      </label>
      <div aria-invalid={erreur ? true : undefined}>{children}</div>
      {erreur && (
        <p id={`${idChamp}-erreur`} role="alert" className="text-xs font-medium text-red-600 dark:text-red-400">
          {erreur}
        </p>
      )}
      {aide && !erreur && <p className="text-xs text-muted-foreground">{aide}</p>}
    </div>
  );
}
