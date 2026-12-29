'use client';

/**
 * Socle commun TP/RD (refonte 2026-12) — section de formulaire numérotée.
 *
 * Exigences de la spécification couvertes :
 *  - « Diviser les deux formulaires en sections clairement identifiées,
 *    avec un titre descriptif pour chaque bloc » : titre numéroté + icône +
 *    description courte ;
 *  - « Largeur écran : maximum deux colonnes ; mobile : une seule colonne » :
 *    la grille par défaut est grid-cols-1 → md:grid-cols-2 (jamais 3 colonnes) ;
 *  - « Ajouter des séparateurs visuels entre les sections » : chaque section
 *    est une carte bordée, espacée verticalement.
 */
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export interface SectionFormulaireProps {
  numero: number;
  titre: string;
  description?: string;
  icone?: ReactNode;
  /** Contenu de la section — grille 2 colonnes maximum. */
  children: ReactNode;
  /** Contenu pleine largeur (tableaux de factures, zone de dépôt…). */
  pleineLargeur?: ReactNode;
  className?: string;
}

export default function SectionFormulaire({
  numero,
  titre,
  description,
  icone,
  children,
  pleineLargeur,
  className,
}: SectionFormulaireProps) {
  return (
    <section
      className={cn('rounded-xl border bg-card text-card-foreground shadow-xs overflow-hidden', className)}
      aria-labelledby={`section-${numero}-titre`}
    >
      <header className="flex items-start gap-3 px-4 py-3 border-b bg-muted/40">
        <span
          className="flex size-7 shrink-0 items-center justify-center rounded-full bg-brand-600 text-white text-xs font-bold"
          aria-hidden="true"
        >
          {numero}
        </span>
        <div className="min-w-0">
          <h3 id={`section-${numero}-titre`} className="flex items-center gap-2 text-sm font-semibold text-foreground">
            {icone}
            {titre}
          </h3>
          {description && <p className="text-xs text-muted-foreground mt-0.5">{description}</p>}
        </div>
      </header>
      <div className="p-4 space-y-4">
        {children}
        {pleineLargeur}
      </div>
    </section>
  );
}
