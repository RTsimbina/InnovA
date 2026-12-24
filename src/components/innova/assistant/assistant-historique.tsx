'use client';

/**
 * assistant-historique.tsx — Section « Historique des conversations » (2.0).
 * Liste les conversations persistées côté serveur (isolation userId stricte :
 * le serveur ne renvoie que celles de l'utilisateur connecté). Reprise du fil
 * ou suppression individuelle. Aucun contenu métier : titres, dates, volumes.
 */
import { useEffect } from 'react';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { History, MessagesSquare, Trash2, RotateCcw, Loader2 } from 'lucide-react';
import type { ConversationListe } from './types';

interface AssistantHistoriqueProps {
  historique: ConversationListe[];
  chargement: boolean;
  conversationId: string | null;
  onCharger: () => void;
  onOuvrir: (id: string) => void;
  onSupprimer: (id: string) => void;
}

export default function AssistantHistorique({
  historique, chargement, conversationId, onCharger, onOuvrir, onSupprimer,
}: AssistantHistoriqueProps) {
  useEffect(() => {
    onCharger();
  }, [onCharger]);

  const formater = (iso: string) => {
    try {
      return new Date(iso).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });
    } catch {
      return iso;
    }
  };

  return (
    <Card className="p-3">
      <div className="flex items-center justify-between gap-2 mb-2">
        <div className="flex items-center gap-2">
          <History className="h-4 w-4 text-brand-600" />
          <h3 className="text-sm font-semibold">Historique des conversations</h3>
        </div>
        <Button variant="ghost" size="sm" className="h-6 px-2 text-[11px] gap-1" onClick={onCharger} disabled={chargement}>
          {chargement ? <Loader2 className="h-3 w-3 animate-spin" /> : <RotateCcw className="h-3 w-3" />} Actualiser
        </Button>
      </div>

      {historique.length === 0 ? (
        <p className="text-xs text-muted-foreground px-1 py-2">
          Aucune conversation archivée. Les échanges de la Conversation principale sont conservés 90 jours, visibles par vous seul.
        </p>
      ) : (
        <ul className="divide-y divide-border">
          {historique.map((c) => (
            <li key={c.id} className="flex items-center gap-2 py-2 px-1">
              <MessagesSquare className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
              <div className="min-w-0 flex-1">
                <p className="text-xs font-medium truncate">{c.titre || 'Sans titre'}</p>
                <p className="text-[10px] text-muted-foreground">
                  {formater(c.updatedAt)} · {c.nbMessages} échange(s)
                  {c.id === conversationId ? ' · fil courant' : ''}
                </p>
              </div>
              {c.id === conversationId && (
                <Badge variant="outline" className="text-[9px] shrink-0 border-brand-300 dark:border-brand-800 text-brand-600 dark:text-brand-400">
                  actif
                </Badge>
              )}
              <Button variant="ghost" size="sm" className="h-6 px-2 text-[11px] shrink-0" onClick={() => onOuvrir(c.id)}>
                Ouvrir
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="h-6 w-6 p-0 shrink-0 text-muted-foreground hover:text-red-600"
                onClick={() => onSupprimer(c.id)}
                aria-label={`Supprimer la conversation « ${c.titre} »`}
              >
                <Trash2 className="h-3 w-3" />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
