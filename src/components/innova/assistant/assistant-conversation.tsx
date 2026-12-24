'use client';

/**
 * Présentateur de la conversation de l'assistant (refactoring P2 — extrait du
 * monolithe assistant-view.tsx ; étendu conversationnel 2.0) : bulles
 * utilisateur/assistant, erreurs, cartes de résultat, questions complémentaires
 * cliquables et badge de mode (déterministe / enrichi par reformulation LLM).
 * Le défilement automatique est piloté par la ref passée par la page.
 */
import type { RefObject } from 'react';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Bot, User, Loader2, Sparkles, HelpCircle } from 'lucide-react';
import { cn } from '@/lib/utils';
import { CarteResultat } from './assistant-resultat';
import type { Message } from './types';

interface AssistantConversationProps {
  messages: Message[];
  enCours: boolean;
  finRef: RefObject<HTMLDivElement | null>;
  /** Liens vers la Table des Dossiers : rôle interne uniquement (jamais portail). */
  liensAutorises?: boolean;
  /** Chat 2.0 : clic sur une question complémentaire proposée */
  onPoserOption?: (questionId: string, question: string) => void;
}

export default function AssistantConversation({ messages, enCours, finRef, liensAutorises = false, onPoserOption }: AssistantConversationProps) {
  return (
    <ScrollArea className="flex-1 min-h-0">
      <div className="p-4 space-y-4 max-w-4xl mx-auto">
        {messages.map((m) =>
          m.role === 'user' ? (
            <div key={m.id} className="flex justify-end">
              <div className="max-w-[80%] flex items-start gap-2">
                <div className="bg-brand-600 text-white text-sm px-4 py-2.5 rounded-2xl rounded-br-sm whitespace-pre-wrap break-words">
                  {m.texte}
                </div>
                <div className="h-7 w-7 rounded-full bg-brand-600/10 flex items-center justify-center shrink-0 mt-0.5">
                  <User className="h-3.5 w-3.5 text-brand-600" />
                </div>
              </div>
            </div>
          ) : (
            <div key={m.id} className="flex justify-start">
              <div className="max-w-[90%] flex items-start gap-2 min-w-0">
                <div className="h-7 w-7 rounded-full bg-muted flex items-center justify-center shrink-0 mt-0.5">
                  <Bot className="h-3.5 w-3.5 text-muted-foreground" />
                </div>
                <div className="min-w-0 space-y-1.5">
                  {m.erreur ? (
                    <div className="bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 text-red-700 dark:text-red-300 text-sm px-4 py-2.5 rounded-2xl rounded-bl-sm">
                      {m.erreur}
                    </div>
                  ) : (
                    <>
                      {m.texte && !m.resultat && (
                        <div className="bg-muted text-sm px-4 py-2.5 rounded-2xl rounded-bl-sm whitespace-pre-wrap break-words">
                          {m.texte}
                        </div>
                      )}
                      {m.resultat && <CarteResultat resultat={m.resultat} liensAutorises={liensAutorises} />}
                      {/* Reformulation LLM — décorative ; la carte reste la source des chiffres */}
                      {m.reformulation && (
                        <div className="bg-muted/60 border border-dashed border-muted-foreground/30 rounded-lg px-3 py-2">
                          <p className="text-[10px] text-muted-foreground flex items-center gap-1 mb-1">
                            <Sparkles className="h-3 w-3" />
                            Reformulation {m.mode === 'enrichi' ? 'assistée' : ''}
                          </p>
                          <p className="text-xs text-muted-foreground italic whitespace-pre-wrap break-words">{m.reformulation}</p>
                        </div>
                      )}
                      {/* Questions complémentaires proposées (clarification) */}
                      {m.options && m.options.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {m.options.map((o) => (
                            <button
                              key={o.questionId}
                              type="button"
                              onClick={() => onPoserOption?.(o.questionId, o.question)}
                              className="inline-flex items-center gap-1 text-[11px] border border-brand-300 dark:border-brand-800 text-brand-700 dark:text-brand-300 rounded-full px-2.5 py-1 hover:bg-brand-50 dark:hover:bg-brand-950/40 transition-colors"
                            >
                              <HelpCircle className="h-3 w-3 shrink-0" />
                              <span className="truncate max-w-[280px]">{o.question}</span>
                            </button>
                          ))}
                        </div>
                      )}
                      {m.mode && (
                        <p className={cn('text-[9px] text-muted-foreground px-1')}>
                          {m.mode === 'enrichi'
                            ? 'Réponse calculée depuis la base · reformulation assistée'
                            : 'Réponse calculée directement depuis la base'}
                        </p>
                      )}
                    </>
                  )}
                </div>
              </div>
            </div>
          )
        )}
        {enCours && (
          <div className="flex justify-start">
            <div className="flex items-center gap-2 bg-muted px-4 py-2.5 rounded-2xl rounded-bl-sm">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
              <span className="text-xs text-muted-foreground">Calcul de la réponse à partir de la base...</span>
            </div>
          </div>
        )}
        <div ref={finRef} />
      </div>
    </ScrollArea>
  );
}
