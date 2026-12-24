import { db } from '@/lib/db';
import { callLLM } from '@/lib/llm';
import { logParametreChange } from '@/lib/audit-log';
import type { AssistantContext, AssistantResult, ParamValeurs } from './types';
import { AssistantError } from './types';
import { questionParId } from './catalog';
import { executerQuestion } from './engine';
import { analyserMessage, normaliserTexte } from './nlu';
import { connaissanceStatut, trouverBlocage } from './connaissances';
import { listesStatiques } from './suggestions';
import { nettoyerEntree, encadrerHistorique, PROMPT_SYSTEM_REFORMULATION, type RepliqueHistorique } from './guard';
import { profilIaDuContexte, type ProfilIa } from './profiles';

// ─── Orchestrateur conversationnel (100 % serveur) ───────────────────────────
//
// Le modèle de langage est OPTIONNEL et décoratif : il reformule un contenu
// DÉJÀ calculé par le moteur déterministe. Toute donnée chiffrée provient
// d'executerQuestion (requêtes prédéfinies, périmètre forcé). En cas
// d'indisponibilité du fournisseur, d'entrée suspecte ou de quota épuisé, la
// réponse déterministe complète est renvoyée (mode « deterministe »).

const CONSERVATION_JOURS = 90;
const TITRE_MAX = 60;

export type TypeReponseChat = 'RESULTAT' | 'CLARIFICATION' | 'CONNAISSANCE' | 'REFUS' | 'VIDE';

export interface OptionChat {
  questionId: string;
  question: string;
  params?: ParamValeurs;
}

export interface ReponseChat {
  conversationId: string;
  titre: string;
  type: TypeReponseChat;
  /** Texte authoritative (synthèse déterministe / question complémentaire / explication) */
  texte: string;
  /** Carte structurée (source de vérité des chiffres) pour RESULTAT */
  result?: AssistantResult;
  /** Questions complémentaires cliquables (clarification / inconnu) */
  options?: OptionChat[];
  /** Traçabilité de la réponse (question réellement exécutée) */
  sources?: { questionId: string; question: string; date: string }[];
  /** Reformulation LLM — décorative, JAMAIS la source des chiffres */
  reformulation?: string | null;
  mode: 'deterministe' | 'enrichi';
  profil: ProfilIa;
  date: string;
}

interface MetadonneesAssistant {
  intention?: string;
  questionId?: string;
  mode?: string;
  suspecte?: boolean;
}

/** Purge opportuniste : conversations de l'utilisateur au-delà de 90 jours. */
async function purgerAnciennesConversations(userId: string): Promise<void> {
  const limite = new Date(Date.now() - CONSERVATION_JOURS * 86_400_000);
  await db.assistantConversation.deleteMany({ where: { userId, updatedAt: { lt: limite } } });
}

/** Charge la dernière intention exécutée du fil (support du suivi « et pour … ? »). */
async function chargerPrecedent(conversationId: string): Promise<{ questionId?: string; params?: ParamValeurs } | undefined> {
  const dernieres = await db.assistantMessage.findMany({
    where: { conversationId, auteur: 'assistant' },
    orderBy: { createdAt: 'desc' },
    take: 1,
    select: { metadonnees: true },
  });
  const meta = dernieres[0]?.metadonnees as MetadonneesAssistant | null | undefined;
  if (!meta?.questionId) return undefined;
  const question = questionParId(meta.questionId);
  if (!question) return undefined;
  return { questionId: meta.questionId };
}

/** Reformulation LLM — purement décorative, bornée, jamais la source des chiffres. */
async function reformuler(messageNettoye: string, result: AssistantResult, historique: RepliqueHistorique[]): Promise<string | null> {
  try {
    const synthese = result.synthese || result.titre;
    const messages = historique.length ? `Derniers échanges :\n${encadrerHistorique(historique)}\n\n` : '';
    const promptUtilisateur = `${messages}Texte exact à reformuler :\n"""\n${synthese}\n"""\n\nQuestion de l'utilisateur : ${messageNettoye}`;
    const texte = await callLLM(PROMPT_SYSTEM_REFORMULATION, promptUtilisateur);
    if (!texte || texte.length > 800) return null;
    return texte.trim();
  } catch {
    return null;
  }
}

/** Traite un message du chat : garde → NLU → moteur → persistance → réponse. */
export async function traiterMessageChat(
  ctx: AssistantContext,
  messageBrut: unknown,
  conversationIdBrut: unknown,
  serviceResponsable: string | null,
  request: Request
): Promise<ReponseChat> {
  const profil = profilIaDuContexte(ctx, serviceResponsable);
  const entree = nettoyerEntree(messageBrut);

  // ── Conversation : résolution / création (+ purge opportuniste) ──────────
  let conversation = null as null | { id: string; titre: string };
  const idDemande = typeof conversationIdBrut === 'string' ? conversationIdBrut : '';
  if (idDemande) {
    const trouvee = await db.assistantConversation.findFirst({
      where: { id: idDemande, userId: ctx.userId },
      select: { id: true, titre: true },
    });
    // Isolation : une conversation d'un autre utilisateur est simplement inconnue.
    if (!trouvee) throw new AssistantError('Conversation inconnue ou inaccessible.', 404);
    conversation = trouvee;
  } else {
    await purgerAnciennesConversations(ctx.userId);
    const brutTronque = typeof messageBrut === 'string' ? messageBrut.slice(0, TITRE_MAX) : 'Nouvelle conversation';
    const creee = await db.assistantConversation.create({
      data: { userId: ctx.userId, role: ctx.role, titre: brutTronque || 'Nouvelle conversation' },
      select: { id: true, titre: true },
    });
    conversation = creee;
  }

  // ── Persistance du message utilisateur (traçabilité, bornée) ─────────────
  const brutPourTrace = typeof messageBrut === 'string' ? messageBrut.slice(0, 500) : '';
  await db.assistantMessage.create({
    data: {
      conversationId: conversation.id,
      auteur: 'utilisateur',
      contenu: brutPourTrace || '(message vide)',
      metadonnees: entree.suspecte ? { suspecte: true } : undefined,
    },
  });

  // ── Garde : entrée suspecte → refus générique (jamais de NLU ni de LLM) ──
  if (entree.suspecte) {
    const texte =
      'Votre message a été refusé par le garde de sécurité de l\u2019assistant. ' +
      'Reformulez votre demande en language naturel (une question métier sur vos données).';
    await db.assistantMessage.create({
      data: { conversationId: conversation.id, auteur: 'assistant', contenu: texte, metadonnees: { intention: 'REFUS' } },
    });
    await tracerConsultation(ctx, 'CHAT_REFUS', request);
    return {
      conversationId: conversation.id,
      titre: conversation.titre,
      type: 'REFUS',
      texte,
      mode: 'deterministe',
      profil,
      date: new Date().toISOString(),
    };
  }

  // ── Entrée vide ──────────────────────────────────────────────────────────
  if (!entree.texte) {
    const texte = 'Veuillez saisir votre question en français (ex. : « combien de dossiers en retard ce mois-ci ? »).';
    await db.assistantMessage.create({
      data: { conversationId: conversation.id, auteur: 'assistant', contenu: texte, metadonnees: { intention: 'VIDE' } },
    });
    return {
      conversationId: conversation.id,
      titre: conversation.titre,
      type: 'VIDE',
      texte,
      mode: 'deterministe',
      profil,
      date: new Date().toISOString(),
    };
  }

  // ── NLU (avec contexte du fil pour les suivis) ───────────────────────────
  const precedent = await chargerPrecedent(conversation.id);
  const intention = analyserMessage(entree.texte, ctx.role, precedent);
  const date = new Date().toISOString();

  // ── Explications déterministes (statuts, délais, blocages) ───────────────
  if (intention.genre === 'CONNAISSANCE_STATUT' && intention.statut) {
    const s = connaissanceStatut(intention.statut);
    if (s) {
      const texte = `${s.label} — ${s.description} Étape suivante : ${s.etapeSuivante}` +
        (s.delaiCibleJours > 0 ? ` Délai cible du circuit : ${s.delaiCibleJours} jour(s) — au-delà, le dossier apparaît dans les retards.` : '');
      await db.assistantMessage.create({
        data: { conversationId: conversation.id, auteur: 'assistant', contenu: texte, metadonnees: { intention: intention.genre } },
      });
      await tracerConsultation(ctx, `CONNAISSANCE:${s.valeur}`, request);
      return {
        conversationId: conversation.id, titre: conversation.titre, type: 'CONNAISSANCE', texte,
        mode: 'deterministe', profil, date,
      };
    }
  }
  if (intention.genre === 'CONNAISSANCE_BLOCAGE' && intention.blocageCle) {
    const b = trouverBlocage(normaliserTexte(entree.texte));
    if (b) {
      const texte = `${b.titre} — ${b.explication} À faire : ${b.action}`;
      await db.assistantMessage.create({
        data: { conversationId: conversation.id, auteur: 'assistant', contenu: texte, metadonnees: { intention: intention.genre, questionId: b.cle } },
      });
      await tracerConsultation(ctx, `CONNAISSANCE:${b.cle}`, request);
      return {
        conversationId: conversation.id, titre: conversation.titre, type: 'CONNAISSANCE', texte,
        mode: 'deterministe', profil, date,
      };
    }
  }

  // ── Intention identifiée → moteur déterministe (sécurité inchangée) ──────
  if ((intention.genre === 'INTENTION' || intention.genre === 'SUIVI') && intention.questionId) {
    try {
      const result = await executerQuestion(ctx, intention.questionId, intention.params);
      const historique: RepliqueHistorique[] = (
        await db.assistantMessage.findMany({
          where: { conversationId: conversation.id },
          orderBy: { createdAt: 'desc' },
          take: 6,
          select: { auteur: true, contenu: true },
        })
      ).reverse();
      const reformulation = await reformuler(entree.texte, result, historique);
      const texte = result.synthese || result.titre;
      await db.assistantMessage.create({
        data: {
          conversationId: conversation.id, auteur: 'assistant', contenu: texte,
          metadonnees: { intention: intention.genre, questionId: intention.questionId, mode: reformulation ? 'enrichi' : 'deterministe' },
        },
      });
      await tracerConsultation(ctx, intention.questionId, request);
      return {
        conversationId: conversation.id,
        titre: conversation.titre,
        type: 'RESULTAT',
        texte,
        result,
        sources: [{ questionId: result.questionId, question: result.question, date }],
        reformulation,
        mode: reformulation ? 'enrichi' : 'deterministe',
        profil,
        date,
      };
    } catch (e) {
      if (e instanceof AssistantError) {
        // Paramètre manquant → question complémentaire précise (circuit humain)
        if (e.status === 400 && e.message.includes('requis')) {
          const texte = `Il me manque une précision : ${e.message} Utilisez les filtres de la question ou reformulez (ex. : « dossiers en comptabilité ce mois-ci »).`;
          await db.assistantMessage.create({
            data: { conversationId: conversation.id, auteur: 'assistant', contenu: texte, metadonnees: { intention: 'CLARIFICATION', questionId: intention.questionId } },
          });
          return {
            conversationId: conversation.id, titre: conversation.titre, type: 'CLARIFICATION', texte,
            options: [{ questionId: intention.questionId, question: questionParId(intention.questionId)?.question ?? '' }],
            mode: 'deterministe', profil, date,
          };
        }
        // 403/404 : la question ne relève pas du rôle (fail-closed du moteur)
        await db.assistantMessage.create({
          data: { conversationId: conversation.id, auteur: 'assistant', contenu: e.message, metadonnees: { intention: 'REFUS' } },
        });
        await tracerConsultation(ctx, 'CHAT_REFUS', request);
        return {
          conversationId: conversation.id, titre: conversation.titre, type: 'REFUS', texte: e.message,
          mode: 'deterministe', profil, date,
        };
      }
      throw e;
    }
  }

  // ── Ambigu → questions complémentaires (jamais de choix arbitraire) ──────
  if (intention.genre === 'AMBIGU' && intention.candidats?.length) {
    const texte =
      'Votre demande peut correspondre à plusieurs analyses. Laquelle vous intéresse ? ' +
      '(vous pouvez aussi préciser un statut ou une période dans votre question)';
    const options: OptionChat[] = intention.candidats.map((c) => ({ questionId: c.questionId, question: c.question }));
    await db.assistantMessage.create({
      data: {
        conversationId: conversation.id, auteur: 'assistant', contenu: texte,
        metadonnees: { intention: 'CLARIFICATION', questionId: options[0]?.questionId },
      },
    });
    await tracerConsultation(ctx, 'CHAT_CLARIFICATION', request);
    return {
      conversationId: conversation.id, titre: conversation.titre, type: 'CLARIFICATION', texte,
      options, mode: 'deterministe', profil, date,
    };
  }

  // ── Inconnu → FAQ du rôle (liste statique curatée, aucune donnée) ────────
  const { faq } = listesStatiques(ctx.role);
  const texte = faq.length
    ? 'Je n\u2019ai pas identifié de correspondance exacte. Voici des questions fréquemment posées pour votre périmètre :'
    : 'Je n\u2019ai pas identifié de correspondance exacte. Explorez le catalogue de questions de votre assistant ou reformulez avec un statut et une période.';
  const options: OptionChat[] = faq.map((s) => ({ questionId: s.questionId, question: s.question ?? s.questionId }));
  await db.assistantMessage.create({
    data: { conversationId: conversation.id, auteur: 'assistant', contenu: texte, metadonnees: { intention: 'FAQ' } },
  });
  return {
    conversationId: conversation.id, titre: conversation.titre, type: 'CLARIFICATION', texte,
    options, mode: 'deterministe', profil, date,
  };
}

/** Trace audit du chat — QUI/QUOI/QUAND, aucune donnée métier (comme F4). */
async function tracerConsultation(ctx: AssistantContext, objet: string, request: Request): Promise<void> {
  try {
    await logParametreChange({
      entite: 'AssistantChat',
      entiteId: objet,
      champ: 'CONSULTATION',
      action: 'CONSULTATION',
      niveau: 'INFO',
      module: 'Assistant IA',
      objet,
      ancienneValeur: null,
      nouvelleValeur: null,
      modifiePar: ctx.nom || ctx.email || 'inconnu',
      modifieParId: ctx.userId,
      roleUtilisateur: ctx.role,
      metadonnees: JSON.stringify({ objet }),
      request: request as Parameters<typeof logParametreChange>[0]['request'],
    });
  } catch (e) {
    console.error('[CHAT] Trace de consultation échouée :', e);
  }
}
