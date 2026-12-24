'use client';

/**
 * Assistant IA 2.0 — page d'assemblage « assistant conversationnel ».
 *
 * Organisation (prompt du chantier, §2.B — chaque section est rendue pour
 * TOUT profil avec les données de SON périmètre, calculées côté serveur) :
 *   1. Conversation principale (chat libre en français + questions du catalogue) ;
 *   2. Historique des conversations (persisté serveur, isolation userId) ;
 *   3. Suggestions intelligentes (accueil personnalisé + priorisation + FAQ) ;
 *   4. Analyse des dossiers (catalogue du rôle — colonne latérale / compact) ;
 *   5. Analyse et reporting (questions d'analyse du rôle) ;
 *   6. Alertes et surveillance (conditions réelles vérifiées avant affichage) ;
 *   7. Paramètres et supervision IA (profil, usage, canal LLM — aucun secret).
 *
 * Règle fondamentale : l'IA assiste, explique et propose — elle ne remplace
 * jamais les règles métier, les habilitations ou les décisions humaines.
 * Aucune écriture : les réponses sont calculées depuis la base, dans le
 * périmètre du rôle ; la reformulation LLM est optionnelle et décorative.
 */
import { useEffect, useRef, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Card } from '@/components/ui/card';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Button } from '@/components/ui/button';
import {
  Search, ShieldCheck, TriangleAlert, MessageCircleQuestion, MessagesSquare, Plus,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { CatalogueListe, AssistantCatalogueCompact } from './assistant/assistant-catalogue';
import AssistantConversation from './assistant/assistant-conversation';
import AssistantBarreQuestion from './assistant/assistant-barre-question';
import AssistantChatBar from './assistant/assistant-chat-bar';
import AssistantHistorique from './assistant/assistant-historique';
import AssistantSupervision from './assistant/assistant-supervision';
import AssistantSuggestions, { AssistantAccueil } from './assistant/assistant-suggestions';
import { useAssistant } from './assistant/use-assistant';

/** En-tête numéroté des 7 sections (prompt §2.B). */
function TitreSection2o({ numero, titre }: { numero: number; titre: string }) {
  return (
    <div className="flex items-center gap-2">
      <span className="h-6 w-6 rounded-full bg-brand-600/10 text-brand-700 dark:text-brand-300 text-xs font-semibold flex items-center justify-center shrink-0">
        {numero}
      </span>
      <h2 className="text-sm font-semibold">{titre}</h2>
    </div>
  );
}

export default function AssistantView({ compact = false }: { compact?: boolean }) {
  const assistant = useAssistant();
  const finRef = useRef<HTMLDivElement>(null);
  const [suggestionsOuvertes, setSuggestionsOuvertes] = useState(true);

  useEffect(() => {
    finRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [assistant.messages, assistant.enCours]);

  if (assistant.chargement) {
    return (
      <div className="h-full flex items-center justify-center">
        <div className="flex flex-col items-center gap-3">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-brand-600 border-t-transparent" />
          <p className="text-sm text-muted-foreground">Chargement de l&apos;assistant...</p>
        </div>
      </div>
    );
  }

  if (assistant.erreur) {
    return (
      <div className="h-full flex items-center justify-center p-6">
        <Card className="max-w-md p-6 text-center">
          <TriangleAlert className="h-8 w-8 mx-auto text-amber-500 mb-2" />
          <p className="text-sm text-muted-foreground">{assistant.erreur}</p>
        </Card>
      </div>
    );
  }

  return (
    <div className={cn('flex h-full min-h-0', compact ? 'flex-col' : '')}>
      {/* ─── 4. Analyse des dossiers : catalogue (desktop) ─── */}
      {!compact && (
        <aside className="w-72 shrink-0 border-r flex flex-col min-h-0">
          <div className="p-3 border-b space-y-2">
            <div className="flex items-center gap-2">
              <MessageCircleQuestion className="h-4 w-4 text-brand-600" />
              <h3 className="text-sm font-semibold">Analyse des dossiers</h3>
            </div>
            <div className="relative">
              <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
              <Input
                value={assistant.recherche}
                onChange={(e) => assistant.setRecherche(e.target.value)}
                placeholder="Rechercher une question..."
                className="pl-8 h-8 text-xs"
              />
            </div>
            {assistant.catalogue?.role && (
              <Badge variant="outline" className="text-[10px] w-fit border-brand-300 dark:border-brand-800 text-brand-600 dark:text-brand-400">
                {assistant.catalogue.total} questions pour votre rôle
              </Badge>
            )}
          </div>
          <ScrollArea className="flex-1 min-h-0">
            <CatalogueListe
              categories={assistant.categories}
              questionActiveId={assistant.questionActive?.id ?? null}
              choisirQuestion={assistant.choisirQuestion}
            />
          </ScrollArea>
        </aside>
      )}

      {/* ─── Zone principale : 7 sections ─── */}
      <div className="flex-1 flex flex-col min-h-0">
        <ScrollArea className="flex-1 min-h-0">
          <div className={cn('space-y-6 p-4 mx-auto', compact ? 'max-w-full' : 'max-w-5xl')}>

            {/* ─── 1. Conversation principale ─── */}
            <section aria-label="Conversation principale" className="space-y-2">
              <TitreSection2o numero={1} titre="Conversation principale" />
              <Card className="flex flex-col border shadow-sm overflow-hidden h-[clamp(26rem,55vh,34rem)]">
                <div className="px-4 py-2 border-b bg-muted/30 flex items-center justify-between gap-2 shrink-0">
                  <div className="flex items-center gap-2 min-w-0">
                    <ShieldCheck className="h-3.5 w-3.5 text-brand-600 shrink-0" />
                    <p className="text-[11px] text-muted-foreground truncate">
                      Réponses calculées depuis la base — votre rôle et votre périmètre sont vérifiés à chaque requête.
                    </p>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-6 px-2 text-[11px] gap-1 shrink-0"
                    onClick={assistant.nouvelleConversation}
                  >
                    <Plus className="h-3 w-3" /> Nouvelle conversation
                  </Button>
                </div>

                <AssistantConversation
                  messages={assistant.messages}
                  enCours={assistant.enCours}
                  finRef={finRef}
                  liensAutorises={!compact}
                  onPoserOption={(questionId, question) => assistant.poserOption(questionId, question)}
                />

                {/* ─── Saisie libre (chat 2.0, français naturel) ─── */}
                <AssistantChatBar enCours={assistant.enCours} onEnvoyer={(t) => void assistant.poserMessageLibre(t)} />

                {/* ─── Barre de question active + paramètres (catalogue) ─── */}
                <AssistantBarreQuestion
                  questionActive={assistant.questionActive}
                  parametres={assistant.parametres}
                  options={assistant.catalogue?.options ?? {}}
                  requisComplets={assistant.requisComplets}
                  enCours={assistant.enCours}
                  onParametreChange={assistant.changerParametre}
                  onPoser={() => void assistant.poserQuestion()}
                  onFermer={assistant.fermerQuestion}
                />
              </Card>
            </section>

            {/* ─── 2. Historique des conversations ─── */}
            <section aria-label="Historique des conversations" className="space-y-2">
              <TitreSection2o numero={2} titre="Historique des conversations" />
              <AssistantHistorique
                historique={assistant.historique}
                chargement={assistant.chargementHistorique}
                conversationId={assistant.conversationId}
                onCharger={() => void assistant.chargerHistorique()}
                onOuvrir={(id) => void assistant.ouvrirConversation(id)}
                onSupprimer={(id) => void assistant.supprimerConversation(id)}
              />
            </section>

            {/* ─── 3-6. Suggestions intelligentes + analyse + alertes ─── */}
            <section aria-label="Suggestions intelligentes" className="space-y-2">
              <TitreSection2o numero={3} titre="Suggestions intelligentes" />
              {/* Accueil personnalisé : toujours visible (indépendant du filtre) */}
              {assistant.suggestions && (
                <AssistantAccueil nom={assistant.suggestions.nom} roleLabel={assistant.suggestions.roleLabel} />
              )}
              <div>
                <button
                  type="button"
                  onClick={() => setSuggestionsOuvertes((v) => !v)}
                  className="flex items-center gap-1.5 text-[11px] text-muted-foreground hover:text-foreground transition-colors mb-2"
                  aria-expanded={suggestionsOuvertes}
                >
                  <MessagesSquare className="h-3.5 w-3.5" />
                  {suggestionsOuvertes ? 'Masquer les suggestions' : 'Afficher les suggestions'}
                </button>
                {suggestionsOuvertes && assistant.suggestions && (
                  <AssistantSuggestions
                    suggestions={assistant.suggestions}
                    chargement={assistant.chargementSuggestions}
                    onPoser={assistant.poserSuggestion}
                    onRafraichir={() => void assistant.chargerSuggestions()}
                  />
                )}
              </div>
            </section>

            {/* ─── Sélecteur compact (portails externes = Analyse des dossiers) ─── */}
            {compact && (
              <section aria-label="Analyse des dossiers" className="space-y-2">
                <TitreSection2o numero={4} titre="Analyse des dossiers" />
                <AssistantCatalogueCompact
                  questionActive={assistant.questionActive}
                  totalQuestions={assistant.catalogue?.total ?? 0}
                  recherche={assistant.recherche}
                  onRechercheChange={assistant.setRecherche}
                  categories={assistant.categories}
                  questionActiveId={assistant.questionActive?.id ?? null}
                  onChoisir={assistant.choisirQuestion}
                />
              </section>
            )}

            {/* ─── 7. Paramètres et supervision IA ─── */}
            <section aria-label="Paramètres et supervision IA" className="space-y-2">
              <TitreSection2o numero={7} titre="Paramètres et supervision IA" />
              <AssistantSupervision />
            </section>
          </div>
        </ScrollArea>
      </div>
    </div>
  );
}
