'use client';

/**
 * Assistant IA — page d'assemblage « vue intelligente » (refactoring P2 + P3).
 *
 * Organisation demandée (chaque section est rendue pour TOUT profil — interne,
 * assuré, société cliente, prestataire — avec les données de SON périmètre) :
 *   1. Message d'accueil personnalisé (nom + rôle + date du jour) ;
 *   2. Questions fréquentes ;
 *   3. Mes activités ;
 *   4. Alertes et priorités ;
 *   5. Analyse et rapports ;
 *   6. Zone de conversation (historique de session + barre de question).
 *
 * Les sections 2 à 5 sont calculées CÔTÉ SERVEUR (/api/assistant/suggestions)
 * à partir des données réelles du rôle connecté : aucune alerte n'est
 * affichée sans donnée réelle. Aucune donnée n'est envoyée à un service
 * d'IA externe : les réponses sont calculées depuis la base, dans le
 * périmètre du rôle.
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
import AssistantSuggestions, { AssistantAccueil } from './assistant/assistant-suggestions';
import { useAssistant } from './assistant/use-assistant';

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
      {/* ─── Colonne catalogue (desktop) ─── */}
      {!compact && (
        <aside className="w-72 shrink-0 border-r flex flex-col min-h-0">
          <div className="p-3 border-b space-y-2">
            <div className="flex items-center gap-2">
              <MessageCircleQuestion className="h-4 w-4 text-brand-600" />
              <h3 className="text-sm font-semibold">Catalogue de questions</h3>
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

      {/* ─── Zone principale : accueil + suggestions + conversation ─── */}
      <div className="flex-1 flex flex-col min-h-0">
        <ScrollArea className="flex-1 min-h-0">
          <div className={cn('space-y-4 p-4 mx-auto', compact ? 'max-w-full' : 'max-w-5xl')}>

            {/* ─── 1. Accueil personnalisé ─── */}
            <AssistantAccueil nom={assistant.suggestions?.nom} roleLabel={assistant.suggestions?.roleLabel} />

            {/* ─── Sélecteur compact (portails externes) ─── */}
            {compact && (
              <AssistantCatalogueCompact
                questionActive={assistant.questionActive}
                totalQuestions={assistant.catalogue?.total ?? 0}
                recherche={assistant.recherche}
                onRechercheChange={assistant.setRecherche}
                categories={assistant.categories}
                questionActiveId={assistant.questionActive?.id ?? null}
                onChoisir={assistant.choisirQuestion}
              />
            )}

            {/* ─── 2 à 5. Suggestions du profil (données réelles) ─── */}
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

            {/* ─── 6. Zone de conversation ─── */}
            <Card className="flex flex-col border shadow-sm overflow-hidden h-[clamp(26rem,55vh,34rem)]">
              <div className="px-4 py-2 border-b bg-muted/30 flex items-center justify-between gap-2 shrink-0">
                <div className="flex items-center gap-2 min-w-0">
                  <ShieldCheck className="h-3.5 w-3.5 text-brand-600 shrink-0" />
                  <p className="text-[11px] text-muted-foreground truncate">
                    Réponses calculées directement depuis la base — sans service d&apos;IA externe. Vos données restent dans InnovA.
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
              />

              {/* ─── Barre de question active + paramètres ─── */}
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
          </div>
        </ScrollArea>
      </div>
    </div>
  );
}
