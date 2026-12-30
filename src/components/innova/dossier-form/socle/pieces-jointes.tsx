'use client';

/**
 * Socle commun TP/RD (refonte 2026-12) — section pièces justificatives.
 *
 * Exigences de la spécification couvertes :
 *  - « Autoriser l'ajout de plusieurs fichiers en une seule action » ;
 *  - « Afficher un aperçu (nom, type, taille) pour chaque fichier » ;
 *  - « Contrôler les extensions et la taille avant l'upload » : les règles
 *    EXACTES du serveur (/api/upload + src/lib/storage.ts, constatées à
 *    l'audit) sont appliquées côté client — extensions .pdf/.jpg/.jpeg/.png/
 *    .webp, 10 Mo maximum (l'ancien formulaire acceptait .gif que le serveur
 *    refusait : incohérence corrigée) ;
 *  - « Calcul automatique du nombre de pièces » (compteur affiché) ;
 *  - « Autoriser la suppression ou le remplacement avant la sauvegarde » ;
 *  - « Associer les documents au dossier » : l'upload reste séquencé après la
 *    création (POST /api/upload avec dossierId — comportement conservé).
 */
import type { RefObject } from 'react';
import { FileText, FileImage, Upload, X, Loader2, AlertTriangle } from 'lucide-react';
import { TYPES_JUSTIFICATIF } from '@/lib/referentiels';
import { cn } from '@/lib/utils';

/** Règles serveur reflétées — source : src/lib/storage.ts + /api/upload. */
export const EXTENSIONS_AUTORISEES = ['.pdf', '.jpg', '.jpeg', '.png', '.webp'] as const;
export const MAX_TAILLE_OCTETS = 10 * 1024 * 1024; // 10 Mo — MAX_TAILLE_OCTETS serveur

export interface PieceJointe {
  file: File;
  type: string;
  id: string;
}

export interface PiecesJointesProps {
  pieces: PieceJointe[];
  enUpload: string[];
  refFichier: RefObject<HTMLInputElement | null>;
  onAjouter: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onSupprimer: (id: string) => void;
  onChangerType: (id: string, type: string) => void;
  /** Erreurs de validation par fichier (messages), issues du contrôle client. */
  erreursFichiers?: string[];
  /** Types suggérés selon le flux (pré-sélection à l'ajout). */
  typeDefaut?: string;
  titreAide?: string;
  erreur?: string | null;
}

function extensionDe(nomFichier: string): string {
  const idx = nomFichier.lastIndexOf('.');
  return idx >= 0 ? nomFichier.slice(idx).toLowerCase() : '';
}

/** Contrôle client aligné sur le serveur — renvoie null si le fichier passe. */
export function validerFichier(file: File): string | null {
  const extension = extensionDe(file.name);
  if (!(EXTENSIONS_AUTORISEES as readonly string[]).includes(extension)) {
    return `« ${file.name} » : extension non autorisée (PDF, JPG, PNG ou WEBP attendu).`;
  }
  if (file.size > MAX_TAILLE_OCTETS) {
    return `« ${file.name} » dépasse la taille maximum de 10 Mo (${Math.ceil(file.size / (1024 * 1024))} Mo).`;
  }
  return null;
}

function tailleLisible(octets: number): string {
  if (octets < 1024) return `${octets} o`;
  if (octets < 1024 * 1024) return `${Math.round(octets / 1024)} Ko`;
  return `${(octets / (1024 * 1024)).toFixed(1)} Mo`;
}

export default function PiecesJointes({
  pieces,
  enUpload,
  refFichier,
  onAjouter,
  onSupprimer,
  onChangerType,
  erreursFichiers,
  titreAide,
  erreur,
}: PiecesJointesProps) {
  const imageTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);
  return (
    <div className="space-y-3">
      <div
        className="rounded-lg border-2 border-dashed border-muted-foreground/25 p-4 text-center hover:border-brand-400 transition-colors cursor-pointer"
        onClick={() => refFichier.current?.click()}
        role="button"
        tabIndex={0}
        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') refFichier.current?.click(); }}
        aria-label="Ajouter des pièces justificatives"
      >
        <Upload className="size-5 mx-auto text-muted-foreground mb-1" aria-hidden="true" />
        <p className="text-xs text-muted-foreground">
          Cliquez pour ajouter des fichiers — plusieurs sélection possibles
        </p>
        <p className="text-[11px] text-muted-foreground/80 mt-0.5">
          PDF, JPG, PNG ou WEBP — 10 Mo maximum par fichier
        </p>
        <input
          ref={refFichier}
          type="file"
          multiple
          // Aligné sur la whitelist serveur (.gif retiré : l'upload API le refusait).
          accept=".pdf,.jpg,.jpeg,.png,.webp"
          className="hidden"
          onChange={onAjouter}
        />
      </div>

      {erreur && (
        <p role="alert" className="text-xs font-medium text-red-600 dark:text-red-400">{erreur}</p>
      )}

      {erreursFichiers && erreursFichiers.length > 0 && (
        <div className="rounded-md border border-amber-300 bg-amber-50 dark:border-amber-800 dark:bg-amber-950/40 p-2 space-y-1">
          {erreursFichiers.map((message, i) => (
            <p key={i} className="flex items-start gap-1.5 text-xs text-amber-800 dark:text-amber-300">
              <AlertTriangle className="size-3.5 mt-0.5 shrink-0" aria-hidden="true" />
              {message}
            </p>
          ))}
        </div>
      )}

      {pieces.length > 0 && (
        <div className="space-y-2">
          {/* Compteur automatique — « calcul automatique du nombre de pièces ». */}
          <p className="text-xs font-medium text-foreground" data-testid="compteur-pieces">
            {pieces.length} pièce{pieces.length > 1 ? 's' : ''} jointe{pieces.length > 1 ? 's' : ''}
          </p>
          {pieces.map(p => {
            const estImage = imageTypes.has(p.file.type) || ['.jpg', '.jpeg', '.png', '.webp'].includes(extensionDe(p.file.name));
            const Icone = estImage ? FileImage : FileText;
            return (
              <div key={p.id} className="flex items-center gap-2 rounded-md border p-2">
                <Icone className="size-4 text-muted-foreground shrink-0" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-medium text-foreground truncate" title={p.file.name}>{p.file.name}</p>
                  <p className="text-[11px] text-muted-foreground">{tailleLisible(p.file.size)}</p>
                </div>
                <select
                  value={p.type}
                  onChange={e => onChangerType(p.id, e.target.value)}
                  aria-label={`Type du justificatif ${p.file.name}`}
                  className="h-7 text-xs rounded-md border bg-transparent px-1"
                >
                  {TYPES_JUSTIFICATIF.map(t => (
                    <option key={t.valeur} value={t.valeur}>{t.label}</option>
                  ))}
                </select>
                {enUpload.includes(p.id) && <Loader2 className="size-3.5 animate-spin text-brand-600" aria-label="Upload en cours" />}
                <button
                  type="button"
                  onClick={() => onSupprimer(p.id)}
                  aria-label={`Supprimer ${p.file.name}`}
                  title="Retirer cette pièce avant l'enregistrement"
                  className="text-red-500 hover:text-red-700 dark:text-red-300 shrink-0"
                >
                  <X className="size-3.5" aria-hidden="true" />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {titreAide && (
        <p className={cn('text-xs text-muted-foreground')}>{titreAide}</p>
      )}
    </div>
  );
}
