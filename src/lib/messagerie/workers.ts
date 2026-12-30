/**
 * messagerie/workers.ts — Traitements automatiques du service de messagerie.
 * ────────────────────────────────────────────────────────────────────────────
 * Logique des SIX workers exécutés EXCLUSIVEMENT par GitHub Actions
 * (endpoints /api/messagerie/workers/*, Bearer CRON_SECRET) :
 *
 *   traiter   (5 min)   : réservation atomique + livraison via le routage
 *                         administré (Postfix / Entreprise / secours) ;
 *   bloques   (15 min)  : verrous expirés, messages incertains/échecs,
 *                         alerte à l'administration (throttlée) ;
 *   surveiller(30 min)  : handshake SMTP des deux infrastructures, santé
 *                         + alertes sur dégradation ;
 *   relances  (1 h)     : relance unique des notifications non lues,
 *                         remontée des incertains anciens ;
 *   alertes   (matin)   : synthèse des problèmes → RapportMessagerie ;
 *   rapport   (soir)    : rapport quotidien archivé + e-mail.
 *
 * Toute la lecture/écriture passe par Neon (Prisma) ; aucune API métier
 * n'appelle ces fonctions d'envoi : elles ne sont pas exportées via des
 * routes métier, uniquement les six endpoints machine.
 */

import { db } from '../db';
import {
  traiterFile,
  recupererOrphelins,
  mettreEnFile,
  STATUTS,
  type ResultatTraitement,
} from '../mail/queue';
import { verifierServeur } from './livraison';
import {
  obtenirConfiguration,
  obtenirServeursActifs,
  lireDestinatairesAdministration,
} from './configuration';
import {
  ETATS_SANTE,
  STATUT_COURRIEL_LABELS,
  debutJourneeAntananarivo,
  type StatutCourriel,
} from './referentiels';
import { NOTIFICATION_TYPES } from '../notifications';

/** Début de la journée courante (00:00 Indian/Antananarivo) — implémentation pure dans referentiels.ts. */
export { debutJourneeAntananarivo };

// ─── Notifications aux administrateurs ───────────────────────────────────────

/** Crée une notification interne pour tous les comptes ADMINISTRATEUR actifs. */
async function notifierAdministrateurs(
  type: string,
  titre: string,
  message: string,
  priorite: 'BASSE' | 'NORMALE' | 'HAUTE' | 'URGENTE' = 'NORMALE',
): Promise<number> {
  const admins = await db.utilisateur.findMany({
    where: { role: 'ADMINISTRATEUR', actif: true },
    select: { id: true },
  });
  if (admins.length === 0) return 0;
  const res = await db.notification.createMany({
    data: admins.map((a) => ({
      destinataireId: a.id,
      type,
      titre,
      message,
      categorie: 'MESSAGERIE',
      priorite,
    })),
  });
  return res.count;
}

/** Met en file l'e-mail d'administration (retourne true si enfilé). */
async function enfileEmailAdministration(
  sujet: string,
  texte: string,
  html: string,
): Promise<boolean> {
  const config = await obtenirConfiguration();
  const destinataires = lireDestinatairesAdministration(config.destinatairesAdministration);
  if (destinataires.length === 0) return false;
  await mettreEnFile({
    destinataires: { to: destinataires },
    destinatairePrincipal: destinataires[0],
    sujet,
    texte,
    html,
    categorie: 'MESSAGERIE',
    priorite: 1,
    source: 'worker-messagerie',
  });
  return true;
}

/** Page HTML minimale pour les synthèses internes (aucune dépendance). */
function tableauHtml(titre: string, lignes: string[]): string {
  return `<div style="font-family:Arial,sans-serif;font-size:14px;color:#1f2937">
<h2 style="color:#0C42A0">${titre}</h2>
<ul>${lignes.map((l) => `<li>${l}</li>`).join('')}</ul>
<p style="color:#6b7280;font-size:12px">Service de messagerie InnovA — traitement automatique GitHub Actions.</p>
</div>`;
}

// ─── Worker 1 — Traitement des e-mails (toutes les 5 minutes) ────────────────

export interface ResultatTraitementWorker extends ResultatTraitement {
  orphelinsRecuperes: number;
}

/**
 * Réserve atomiquement des messages (FOR UPDATE SKIP LOCKED) et les livre
 * via la chaîne active. La réservation elle-même vit dans mail/queue.ts ;
 * le routage Postfix/Entreprise/secours vit dans mail/delivery.ts.
 */
export async function executerTraitement(limite = 25): Promise<ResultatTraitementWorker> {
  const orphelinsRecuperes = await recupererOrphelins();
  const resultat = await traiterFile({ limite });
  return { ...resultat, orphelinsRecuperes };
}

// ─── Worker 2 — Contrôle des messages bloqués (15 minutes) ───────────────────

export interface ResultatControleBloques {
  orphelinsRecuperes: number;
  incertains: number;
  echecs24h: number;
  enAttenteAnciens: number;
  bloques: number;
  serveursIndisponibles: string[];
  alerteNotifiee: number;
  alerteEmailEnfilee: boolean;
}

/** Seuil de throttlage de l'alerte e-mail (une seule par fenêtre de 6 h). */
const FENETRE_THROTTLE_MS = 6 * 60 * 60 * 1000;

export async function executerControleBloques(): Promise<ResultatControleBloques> {
  const orphelinsRecuperes = await recupererOrphelins();
  const depuis24h = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const depuis1h = new Date(Date.now() - 60 * 60 * 1000);

  const [incertains, echecs24h, enAttenteAnciens, bloques, serveurs] = await Promise.all([
    db.courrielSortant.count({ where: { statut: STATUTS.INCERTAIN } }),
    db.courrielSortant.count({ where: { statut: STATUTS.ECHEC, updatedAt: { gte: depuis24h } } }),
    db.courrielSortant.count({ where: { statut: STATUTS.EN_ATTENTE, createdAt: { lt: depuis1h } } }),
    db.courrielSortant.count({ where: { statut: STATUTS.BLOQUE } }),
    db.serveurSmtp.findMany({
      where: { actif: true, statutSante: ETATS_SANTE.INDISPONIBLE },
      select: { nom: true },
    }),
  ]);

  const serveursIndisponibles = serveurs.map((s) => s.nom);
  const anomalies =
    incertains + echecs24h + enAttenteAnciens + bloques + serveursIndisponibles.length;

  let alerteNotifiee = 0;
  let alerteEmailEnfilee = false;

  if (anomalies > 0) {
    const lignes = [
      incertains ? `Messages en livraison incertaine (vérification requise) : ${incertains}` : null,
      echecs24h ? `Échecs des 24 dernières heures : ${echecs24h}` : null,
      enAttenteAnciens ? `Messages en attente depuis plus d'une heure : ${enAttenteAnciens}` : null,
      bloques ? `Messages bloqués : ${bloques}` : null,
      serveursIndisponibles.length
        ? `Serveurs indisponibles : ${serveursIndisponibles.join(', ')}`
        : null,
    ].filter(Boolean) as string[];

    // Throttle : une seule notification d'administration par fenêtre.
    const derniere = await db.notification.findFirst({
      where: { type: NOTIFICATION_TYPES.MESSAGERIE_BLOQUES, createdAt: { gte: new Date(Date.now() - FENETRE_THROTTLE_MS) } },
      select: { id: true },
    });
    if (!derniere) {
      alerteNotifiee = await notifierAdministrateurs(
        NOTIFICATION_TYPES.MESSAGERIE_BLOQUES,
        'Messagerie — messages bloqués détectés',
        lignes.join('\n'),
        'HAUTE',
      );

      const dernierEmail = await db.courrielSortant.findFirst({
        where: { categorie: 'MESSAGERIE', sujet: { contains: 'Alerte messages bloqués' }, createdAt: { gte: new Date(Date.now() - FENETRE_THROTTLE_MS) } },
        select: { id: true },
      });
      if (!dernierEmail) {
        const sujet = `InnovA — Alerte messages bloqués (${anomalies})`;
        const html = tableauHtml('Messagerie — messages bloqués', lignes);
        alerteEmailEnfilee = await enfileEmailAdministration(sujet, lignes.join('\n'), html);
      }
    }
  }

  return {
    orphelinsRecuperes,
    incertains,
    echecs24h,
    enAttenteAnciens,
    bloques,
    serveursIndisponibles,
    alerteNotifiee,
    alerteEmailEnfilee,
  };
}

// ─── Worker 3 — Surveillance SMTP (30 minutes) ───────────────────────────────

export interface ResultatSurveillance {
  verifications: {
    id: string;
    nom: string;
    ok: boolean;
    latenceMs: number;
    erreur?: string;
    etatPrecedent: string;
    etatNouveau: string;
  }[];
  transitions: { nom: string; de: string; a: string }[];
}

export async function executerSurveillance(): Promise<ResultatSurveillance> {
  const serveurs = await obtenirServeursActifs();
  const verifications: ResultatSurveillance['verifications'] = [];
  const transitions: ResultatSurveillance['transitions'] = [];

  for (const serveur of serveurs) {
    const etatPrecedent = serveur.statutSante;
    const verdict = await verifierServeur(serveur);
    const streak = verdict.ok ? 0 : serveur.verificationsEchouees + 1;
    const etatNouveau = verdict.ok ? ETATS_SANTE.OK : ETATS_SANTE.INDISPONIBLE;

    await db.serveurSmtp.update({
      where: { id: serveur.id },
      data: {
        statutSante: etatNouveau,
        derniereVerification: new Date(),
        latenceMs: verdict.latenceMs,
        verificationsEchouees: streak,
        derniereErreurVerif: verdict.ok ? null : (verdict.erreur?.slice(0, 500) ?? null),
        updatedAt: new Date(),
      },
    });

    // Alerte sur la PREMIÈRE dégradation seulement (streak == 1) : pas de
    // spam d'alertes toutes les 30 minutes tant que le serveur reste en panne.
    const degradation = etatPrecedent !== ETATS_SANTE.INDISPONIBLE && !verdict.ok;
    if (degradation) {
      transitions.push({ nom: serveur.nom, de: etatPrecedent, a: etatNouveau });
      await notifierAdministrateurs(
        NOTIFICATION_TYPES.MESSAGERIE_SANTE,
        `Messagerie — serveur « ${serveur.nom} » indisponible`,
        `La surveillance SMTP (GitHub Actions) n'a plus accès au serveur « ${serveur.nom} » (${serveur.hote}:${serveur.port}). Erreur : ${verdict.erreur ?? 'inconnue'}. Les e-mails basculent selon le mode de livraison configuré.`,
        'HAUTE',
      );
      if (streak === 1) {
        await enfileEmailAdministration(
          `InnovA — Serveur SMTP « ${serveur.nom} » indisponible`,
          `La surveillance SMTP n'a plus accès au serveur « ${serveur.nom} » (${serveur.hote}:${serveur.port}). Erreur : ${verdict.erreur ?? 'inconnue'}.`,
          tableauHtml(`Serveur « ${serveur.nom} » indisponible`, [
            `Hôte : ${serveur.hote}:${serveur.port}`,
            `Erreur : ${verdict.erreur ?? 'inconnue'}`,
            'Le routage (principal/secours) s\u2019applique aux prochains envois selon le mode configuré.',
          ]),
        );
      }
    } else if (etatPrecedent === ETATS_SANTE.INDISPONIBLE && verdict.ok) {
      transitions.push({ nom: serveur.nom, de: etatPrecedent, a: etatNouveau });
      await notifierAdministrateurs(
        NOTIFICATION_TYPES.MESSAGERIE_SANTE,
        `Messagerie — serveur « ${serveur.nom} » rétabli`,
        `La surveillance SMTP confirme le rétablissement du serveur « ${serveur.nom} » (${serveur.hote}:${serveur.port}) — latence ${verdict.latenceMs} ms.`,
        'NORMALE',
      );
    }

    verifications.push({
      id: serveur.id,
      nom: serveur.nom,
      ok: verdict.ok,
      latenceMs: verdict.latenceMs,
      erreur: verdict.erreur,
      etatPrecedent,
      etatNouveau,
    });
  }

  return { verifications, transitions };
}

// ─── Worker 4 — Relances (toutes les heures) ─────────────────────────────────

export interface ResultatRelances {
  relanceApresHeures: number;
  notificationsRelancees: number;
  incertainsAnciens: number;
  rappelAdministrateurs: boolean;
}

/** Relance unique : une notification n'est relancée qu'UNE seule fois (relanceeLe). */
export async function executerRelances(): Promise<ResultatRelances> {
  const config = await obtenirConfiguration();
  const relanceApresHeures = Math.max(config.relanceApresHeures, 1);
  const seuil = new Date(Date.now() - relanceApresHeures * 60 * 60 * 1000);

  const aRelancer = await db.notification.findMany({
    where: { lue: false, archivee: false, createdAt: { lt: seuil }, relanceeLe: null },
    orderBy: { createdAt: 'asc' },
    take: 20,
    select: { id: true },
  });

  let notificationsRelancees = 0;
  if (aRelancer.length > 0) {
    const maintenant = new Date();
    const res = await db.notification.updateMany({
      where: { id: { in: aRelancer.map((n) => n.id) }, relanceeLe: null },
      data: { relanceeLe: maintenant },
    });
    notificationsRelancees = res.count;
  }

  // Incertains anciens (> 24 h sans vérification) : rappel administrateurs,
  // throttlé à un rappel par jour.
  const depuis24h = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const [incertainsAnciens, rappelRecent] = await Promise.all([
    db.courrielSortant.count({ where: { statut: STATUTS.INCERTAIN, incertainDepuis: { lt: depuis24h } } }),
    db.notification.findFirst({
      where: { type: NOTIFICATION_TYPES.MESSAGERIE_RELANCE, createdAt: { gte: depuis24h } },
      select: { id: true },
    }),
  ]);

  let rappelAdministrateurs = false;
  if (incertainsAnciens > 0 && !rappelRecent) {
    await notifierAdministrateurs(
      NOTIFICATION_TYPES.MESSAGERIE_RELANCE,
      'Messagerie — livraisons incertaines à vérifier',
      `${incertainsAnciens} message(s) sont en livraison incertaine depuis plus de 24 heures. Vérifiez-les dans Messagerie → E-mails (action « Marquer livré » ou « Renvoyer » après confirmation chez le destinataire).`,
      'HAUTE',
    );
    rappelAdministrateurs = true;
  }

  return { relanceApresHeures, notificationsRelancees, incertainsAnciens, rappelAdministrateurs };
}

// ─── Worker 5 — Alertes quotidiennes (chaque matin) ──────────────────────────

export interface CompteursJournee {
  parStatut: { statut: string; label: string; total: number }[];
  serveursIndisponibles: string[];
  problems: number;
}

/** Compteurs courants + problèmes (fenêtre : état présent). */
export async function compterEtatCourant(): Promise<CompteursJournee> {
  const parStatutRaw = await db.courrielSortant.groupBy({ by: ['statut'], _count: { statut: true } });
  const parStatut = parStatutRaw.map((g) => ({
    statut: g.statut,
    label: STATUT_COURRIEL_LABELS[g.statut as StatutCourriel] ?? g.statut,
    total: g._count.statut,
  }));
  const indisponibles = await db.serveurSmtp.findMany({
    where: { actif: true, statutSante: ETATS_SANTE.INDISPONIBLE },
    select: { nom: true },
  });
  const total = (s: string) => parStatut.find((p) => p.statut === s)?.total ?? 0;
  const problems = total(STATUTS.INCERTAIN) + total(STATUTS.BLOQUE) + indisponibles.length;
  return {
    parStatut,
    serveursIndisponibles: indisponibles.map((s) => s.nom),
    problems,
  };
}

export interface ResultatAlertes {
  type: 'ALERTE_MATIN';
  problems: number;
  parStatut: CompteursJournee['parStatut'];
  serveursIndisponibles: string[];
  rapportId: string | null;
  emailEnfile: boolean;
}

export async function executerAlertesQuotidiennes(): Promise<ResultatAlertes> {
  const etat = await compterEtatCourant();
  const aujourdHui = debutJourneeAntananarivo();

  const lignes = [
    ...etat.parStatut.map((p) => `${p.label} : ${p.total}`),
    ...etat.serveursIndisponibles.map((n) => `Serveur indisponible : ${n}`),
  ];

  const rapport = await db.rapportMessagerie.create({
    data: {
      type: 'ALERTE_MATIN',
      dateRapport: aujourdHui,
      contenu: JSON.stringify({
        parStatut: etat.parStatut,
        serveursIndisponibles: etat.serveursIndisponibles,
        problems: etat.problems,
      }),
      totalEnAttente: etat.parStatut.find((p) => p.statut === STATUTS.EN_ATTENTE)?.total ?? 0,
      totalIncertain: etat.parStatut.find((p) => p.statut === STATUTS.INCERTAIN)?.total ?? 0,
      emailEnfile: false,
    },
    select: { id: true },
  });

  let emailEnfile = false;
  if (etat.problems > 0) {
    const sujet = `InnovA — Alerte messagerie (${etat.problems} problème(s))`;
    const html = tableauHtml('Alerte messagerie du matin', lignes);
    emailEnfile = await enfileEmailAdministration(sujet, lignes.join('\n'), html);
    await db.rapportMessagerie.update({
      where: { id: rapport.id },
      data: { emailEnfile },
    });
  }

  return {
    type: 'ALERTE_MATIN',
    problems: etat.problems,
    parStatut: etat.parStatut,
    serveursIndisponibles: etat.serveursIndisponibles,
    rapportId: rapport.id,
    emailEnfile,
  };
}

// ─── Worker 6 — Rapport de messagerie (chaque soir) ──────────────────────────

export interface ResultatRapport {
  type: 'RAPPORT_SOIR';
  dateRapport: string;
  envoyesJour: number;
  echecsJour: number;
  parStatut: CompteursJournee['parStatut'];
  parCategorie: { categorie: string; total: number }[];
  parServeur: { serveur: string; traitements: number }[];
  rapportId: string;
  emailEnfile: boolean;
}

export async function executerRapportSoir(): Promise<ResultatRapport> {
  const debut = debutJourneeAntananarivo();
  const maintenant = new Date();

  const [envoyesJour, echecsJour, parStatutRaw, parCategorieRaw, serveurs] = await Promise.all([
    db.courrielSortant.count({ where: { statut: STATUTS.ENVOYE, envoyeLe: { gte: debut } } }),
    db.courrielSortant.count({ where: { statut: STATUTS.ECHEC, updatedAt: { gte: debut } } }),
    db.courrielSortant.groupBy({ by: ['statut'], _count: { statut: true } }),
    db.courrielSortant.groupBy({
      by: ['categorie'],
      _count: { categorie: true },
      where: { createdAt: { gte: debut } },
    }),
    db.serveurSmtp.findMany({ select: { id: true, nom: true } }),
  ]);

  const parStatut = parStatutRaw.map((g) => ({
    statut: g.statut,
    label: STATUT_COURRIEL_LABELS[g.statut as StatutCourriel] ?? g.statut,
    total: g._count.statut,
  }));
  const parCategorie = parCategorieRaw.map((g) => ({
    categorie: g.categorie ?? 'Sans catégorie',
    total: g._count.categorie,
  }));

  // Volumes par serveur (dernière tentative du jour — e-mails du jour).
  const parServeurRaw = await db.courrielSortant.groupBy({
    by: ['serveurSmtpId'],
    _count: { serveurSmtpId: true },
    where: {
      OR: [{ envoyeLe: { gte: debut } }, { updatedAt: { gte: debut }, statut: { in: [STATUTS.ECHEC, STATUTS.INCERTAIN] } }],
    },
  });
  const nomParId = new Map(serveurs.map((s) => [s.id, s.nom]));
  const parServeur: { serveur: string; traitements: number }[] = parServeurRaw
    .map((g) => ({
      serveur: g.serveurSmtpId ? nomParId.get(g.serveurSmtpId) ?? 'Serveur supprimé' : 'Chaîne legacy',
      traitements: g._count.serveurSmtpId,
    }));

  const lignes = [
    `E-mails envoyés aujourd'hui : ${envoyesJour}`,
    `Échecs aujourd'hui : ${echecsJour}`,
    ...parStatut.map((p) => `${p.label} (total courant) : ${p.total}`),
    ...parCategorie.map((c) => `Catégorie ${c.categorie} : ${c.total} message(s) du jour`),
    ...parServeur.map((s) => `Serveur « ${s.serveur} » : ${s.traitements} traitement(s) du jour`),
  ];

  const rapport = await db.rapportMessagerie.create({
    data: {
      type: 'RAPPORT_SOIR',
      dateRapport: debut,
      contenu: JSON.stringify({
        envoyesJour,
        echecsJour,
        parStatut,
        parCategorie,
        parServeur,
        genereLe: maintenant.toISOString(),
      }),
      totalEnvoyes: envoyesJour,
      totalEchecs: echecsJour,
      totalEnAttente: parStatut.find((p) => p.statut === STATUTS.EN_ATTENTE)?.total ?? 0,
      totalIncertain: parStatut.find((p) => p.statut === STATUTS.INCERTAIN)?.total ?? 0,
      emailEnfile: false,
    },
    select: { id: true },
  });

  let emailEnfile = false;
  const config = await obtenirConfiguration();
  const destinataires = lireDestinatairesAdministration(config.destinatairesAdministration);
  if (destinataires.length > 0) {
    const sujet = `InnovA — Rapport de messagerie du ${debut.toLocaleDateString('fr-FR')}`;
    const html = tableauHtml('Rapport de messagerie du soir', lignes);
    emailEnfile = await enfileEmailAdministration(sujet, lignes.join('\n'), html);
    await db.rapportMessagerie.update({
      where: { id: rapport.id },
      data: { emailEnfile, destinataires: JSON.stringify(destinataires) },
    });
  }

  return {
    type: 'RAPPORT_SOIR',
    dateRapport: debut.toISOString(),
    envoyesJour,
    echecsJour,
    parStatut,
    parCategorie,
    parServeur,
    rapportId: rapport.id,
    emailEnfile,
  };
}
