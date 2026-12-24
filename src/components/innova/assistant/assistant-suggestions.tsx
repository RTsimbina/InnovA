'use client';

/**
 * assistant-suggestions.tsx — Sections « intelligentes » de la vue Assistant IA :
 *   2. Questions fréquentes (FAQ du rôle)
 *   3. Mes activités (dossiers et tâches réellement en attente dans mon périmètre)
 *   4. Alertes et priorités (conditions réelles vérifiées côté serveur)
 *   5. Analyse et rapports (questions d'analyse du rôle)
 *
 * Chaque carte est cliquable : exécution directe de la question (aucun
 * paramètre requis manquant) ou ouverture préremplie de la barre de question.
 * Les suggestions sont CALCULÉES CÔTÉ SERVEUR à partir des données réelles —
 * cette interface n'affiche jamais d'alerte dont la donnée n'existe pas.
 */
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  HelpCircle, Activity, AlertTriangle, BarChart3, ChevronRight,
  RefreshCw, Loader2, Inbox, ShieldCheck, ListOrdered,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import type { SuggestionCarte, SuggestionsResponse } from './types';

interface Props {
  suggestions: SuggestionsResponse;
  chargement: boolean;
  onPoser: (s: SuggestionCarte) => void;
  onRafraichir: () => void;
}

function CarteSuggestion({ s, onPoser, variante }: { s: SuggestionCarte; onPoser: (s: SuggestionCarte) => void; variante: 'faq' | 'activite' | 'alerte' | 'rapport' }) {
  const urgenceHaute = s.urgence === 'HAUTE';
  return (
    <button
      type="button"
      onClick={() => onPoser(s)}
      title={s.raison ?? 'Exécuter cette question'}
      className={cn(
        'group text-left rounded-lg border p-3 transition-colors h-full w-full',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500',
        variante === 'alerte'
          ? urgenceHaute
            ? 'border-red-200 dark:border-red-900 bg-red-50/60 dark:bg-red-950/30 hover:bg-red-100/70 dark:hover:bg-red-950/50'
            : 'border-amber-200 dark:border-amber-900 bg-amber-50/60 dark:bg-amber-950/30 hover:bg-amber-100/70 dark:hover:bg-amber-950/50'
          : 'bg-card hover:bg-muted/60 border-border',
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <p className="text-xs font-medium leading-snug flex-1">
          {variante === 'faq' || variante === 'rapport'
            ? (s.question ?? s.raison ?? 'Question fréquente')
            : (s.raison ?? s.question ?? '')}
        </p>
        {variante === 'alerte' && s.urgence && (
          <Badge className={cn('text-[9px] px-1.5 py-0 shrink-0', urgenceHaute ? 'bg-red-600 text-white' : 'bg-amber-500 text-white')}>
            {urgenceHaute ? 'URGENT' : 'À suivre'}
          </Badge>
        )}
      </div>
      <p className={cn(
        'mt-2 text-[11px] flex items-center gap-1',
        variante === 'alerte' ? 'text-muted-foreground' : 'text-brand-600 dark:text-brand-400 group-hover:underline',
      )}>
        {variante === 'faq' || variante === 'rapport' ? (
          <>{'Voir la question'} <ChevronRight className="h-3 w-3" /></>
        ) : (
          <>{'Ouvrir le détail'} <ChevronRight className="h-3 w-3" /></>
        )}
      </p>
    </button>
  );
}

function TitreSection({ icone, titre, sousTitre }: { icone: React.ReactNode; titre: string; sousTitre?: string }) {
  return (
    <div className="flex items-center gap-2 mb-2">
      {icone}
      <div>
        <h3 className="text-sm font-semibold leading-tight">{titre}</h3>
        {sousTitre && <p className="text-[10px] text-muted-foreground">{sousTitre}</p>}
      </div>
    </div>
  );
}

function EtatVide({ texte }: { texte: string }) {
  return (
    <div className="rounded-lg border border-dashed p-3 flex items-center gap-2 text-[11px] text-muted-foreground">
      <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-brand-600" />
      <span>{texte}</span>
    </div>
  );
}

export default function AssistantSuggestions({ suggestions, chargement, onPoser, onRafraichir }: Props) {
  const misAJour = new Date(suggestions.genereLe).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  const grilleFaq = 'grid gap-2 grid-cols-1 sm:grid-cols-2 xl:grid-cols-4';

  return (
    <div className="space-y-4">
      {/* ─── En-tête : rafraîchissement automatique ─── */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <p className="text-[11px] text-muted-foreground">
          Suggestions calculées depuis vos données réelles — mise à jour automatique toutes les 60&nbsp;s.
        </p>
        <Button
          variant="outline"
          size="sm"
          className="h-7 text-[11px] gap-1.5"
          onClick={onRafraichir}
          disabled={chargement}
        >
          {chargement ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
          Actualiser <span className="text-muted-foreground">({misAJour})</span>
        </Button>
      </div>

      {/* ─── 2.0 : Recommandations de priorisation (plan d'action classé) ─── */}
      {suggestions.priorisation && suggestions.priorisation.length > 0 && (
        <section aria-label="Recommandations de priorisation">
          <TitreSection
            icone={<ListOrdered className="h-4 w-4 text-brand-600" />}
            titre="Recommandations de priorisation"
            sousTitre="Plan d'action classé — chaque suggestion est datée, priorisée et traçable"
          />
          <ol className="space-y-2">
            {suggestions.priorisation.map((s) => (
              <li key={s.traceId ?? s.questionId}>
                <button
                  type="button"
                  onClick={() => onPoser(s)}
                  className="w-full text-left rounded-lg border p-3 bg-card hover:bg-muted/60 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                >
                  <div className="flex items-center gap-2 mb-1 flex-wrap">
                    <span className="h-5 w-5 rounded-full bg-brand-600 text-white text-[10px] font-semibold flex items-center justify-center shrink-0">
                      {s.rang ?? ''}
                    </span>
                    <Badge
                      className={cn(
                        'text-[9px] px-1.5 py-0 shrink-0',
                        s.priorite === 'HAUTE' ? 'bg-red-600 text-white' : s.priorite === 'MOYENNE' ? 'bg-amber-500 text-white' : 'bg-muted text-muted-foreground',
                      )}
                    >
                      {s.priorite === 'HAUTE' ? 'PRIORITÉ HAUTE' : s.priorite === 'MOYENNE' ? 'PRIORITÉ MOYENNE' : 'À PROGRAMMER'}
                    </Badge>
                    {s.date && (
                      <span className="text-[10px] text-muted-foreground">
                        calculé le {new Date(s.date).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}
                      </span>
                    )}
                    {s.traceId && <span className="text-[9px] text-muted-foreground/70 ml-auto truncate max-w-[140px]">trace : {s.traceId}</span>}
                  </div>
                  <p className="text-xs leading-snug">{s.raison ?? s.question}</p>
                </button>
              </li>
            ))}
          </ol>
        </section>
      )}

      {/* ─── 2. Questions fréquentes ─── */}
      <section aria-label="Questions fréquentes">
        <TitreSection
          icone={<HelpCircle className="h-4 w-4 text-brand-600" />}
          titre="Questions fréquentes"
          sousTitre="Les questions essentielles de votre profil"
        />
        {suggestions.faq.length > 0 ? (
          <div className={grilleFaq}>
            {suggestions.faq.map((s) => (
              <CarteSuggestion key={s.questionId} s={s} onPoser={onPoser} variante="faq" />
            ))}
          </div>
        ) : (
          <EtatVide texte="Aucune question fréquente pour votre profil." />
        )}
      </section>

      {/* ─── 3. Mes activités ─── */}
      <section aria-label="Mes activités">
        <TitreSection
          icone={<Activity className="h-4 w-4 text-sky-600" />}
          titre="Mes activités"
          sousTitre="Ce qui attend votre action dans votre périmètre"
        />
        {chargement && suggestions.activites.length === 0 ? (
          <div className="flex items-center gap-2 text-[11px] text-muted-foreground p-3 border border-dashed rounded-lg">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> Recherche des données...
          </div>
        ) : suggestions.activites.length > 0 ? (
          <div className="grid gap-2 grid-cols-1 sm:grid-cols-2 xl:grid-cols-3">
            {suggestions.activites.map((s) => (
              <CarteSuggestion key={s.questionId} s={s} onPoser={onPoser} variante="activite" />
            ))}
          </div>
        ) : (
          <EtatVide texte="Aucune activité en attente dans votre périmètre — tout est traité." />
        )}
      </section>

      {/* ─── 4. Alertes et priorités ─── */}
      <section aria-label="Alertes et priorités">
        <TitreSection
          icone={<AlertTriangle className="h-4 w-4 text-amber-600" />}
          titre="Alertes et priorités"
          sousTitre="Vérifiées sur les données réelles avant affichage"
        />
        {suggestions.alertes.length > 0 ? (
          <div className="grid gap-2 grid-cols-1 sm:grid-cols-2 xl:grid-cols-3">
            {suggestions.alertes.map((s) => (
              <CarteSuggestion key={s.questionId} s={s} onPoser={onPoser} variante="alerte" />
            ))}
          </div>
        ) : (
          <EtatVide texte="Aucune alerte : rien ne nécessite votre attention dans vos données actuelles." />
        )}
      </section>

      {/* ─── 5. Analyse et rapports ─── */}
      <section aria-label="Analyse et rapports">
        <TitreSection
          icone={<BarChart3 className="h-4 w-4 text-emerald-600" />}
          titre="Analyse et rapports"
          sousTitre="Chiffres, évolutions et répartitions de votre périmètre"
        />
        {suggestions.rapports.length > 0 ? (
          <div className={grilleFaq}>
            {suggestions.rapports.map((s) => (
              <CarteSuggestion key={s.questionId} s={s} onPoser={onPoser} variante="rapport" />
            ))}
          </div>
        ) : (
          <EtatVide texte="Aucun rapport disponible pour votre profil." />
        )}
      </section>
    </div>
  );
}

/** Bandeau d'accueil personnalisé (section 1 de la vue). */
export function AssistantAccueil({ nom, roleLabel }: { nom?: string; roleLabel?: string }) {
  const maintenant = new Date();
  const dateLongue = maintenant.toLocaleDateString('fr-FR', {
    weekday: 'long', day: '2-digit', month: 'long', year: 'numeric',
  });
  return (
    <Card className="p-4 border-brand-200 dark:border-brand-900 bg-gradient-to-r from-brand-50/80 to-card dark:from-brand-950/30 dark:to-card">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="flex items-start gap-3">
          <div className="rounded-lg bg-brand-600 p-2 text-white shrink-0">
            <Inbox className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-base font-semibold leading-tight">
              Bonjour {nom || 'et bienvenue'}{roleLabel ? ` — ${roleLabel}` : ''}
            </h2>
            <p className="text-xs text-muted-foreground mt-0.5 first-letter:uppercase">
              {dateLongue} — voici ce qui compte pour votre périmètre aujourd&apos;hui.
            </p>
          </div>
        </div>
        <Badge variant="outline" className="text-[10px] border-brand-300 dark:border-brand-800 text-brand-600 dark:text-brand-400">
          Assistant InnovA
        </Badge>
      </div>
    </Card>
  );
}
