'use client';

/**
 * assistant-chat-bar.tsx — Saisie libre de la Conversation principale (2.0).
 * Le texte part vers /api/assistant/chat : garde anti-injection → NLU →
 * moteur déterministe (200 questions du rôle, périmètre forcé). La barre ne
 * fait AUCUN traitement local : toute la sécurité reste côté serveur.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { SendHorizonal } from 'lucide-react';
import { cn } from '@/lib/utils';

const LONGUEUR_MAX = 500;

interface AssistantChatBarProps {
  enCours: boolean;
  onEnvoyer: (texte: string) => void;
}

export default function AssistantChatBar({ enCours, onEnvoyer }: AssistantChatBarProps) {
  const [texte, setTexte] = useState('');

  const envoyer = () => {
    const contenu = texte.trim();
    if (!contenu || enCours) return;
    onEnvoyer(contenu);
    setTexte('');
  };

  return (
    <div className="border-t p-2.5 space-y-1.5 shrink-0">
      <div className="flex items-center gap-2">
        <textarea
          value={texte}
          onChange={(e) => setTexte(e.target.value.slice(0, LONGUEUR_MAX))}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              envoyer();
            }
          }}
          rows={1}
          placeholder="Posez votre question en français (ex. : « combien de dossiers en retard ce mois-ci ? »)"
          className="flex-1 resize-none rounded-md border border-input bg-background px-3 py-2 text-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 min-h-[38px] max-h-28"
          aria-label="Votre question à l'assistant"
        />
        <Button
          size="sm"
          className={cn('h-9 shrink-0 gap-1.5')}
          onClick={envoyer}
          disabled={enCours || !texte.trim()}
        >
          <SendHorizonal className="h-3.5 w-3.5" />
          Envoyer
        </Button>
      </div>
      <div className="flex items-center justify-between px-1">
        <p className="text-[10px] text-muted-foreground">
          Compréhension du français côté serveur — vos données restent dans InnovA ; la reformulation assistée est optionnelle.
        </p>
        <span className="text-[10px] text-muted-foreground shrink-0">{texte.length}/{LONGUEUR_MAX}</span>
      </div>
    </div>
  );
}
