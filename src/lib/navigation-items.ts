/**
 * navigation-items.ts — Définition PURE des entrées de navigation interne.
 * ────────────────────────────────────────────────────────────────────────────
 * Extrait de src/app/page.tsx (aucun changement de contenu ni d'ordre) pour
 * rendre la VISIBILITÉ DES MENUS testable (prompt Règle n° 1 — point de
 * contrôle 2 : « la visibilité des menus côté frontend » est vérifiée
 * séparément des autorisations API).
 *
 * Trois niveaux de filtrage (filtrerNavigation, ci-dessous — utilisé par la
 * coque src/app/page.tsx) :
 *   1. `roles` : liste de rôles autorisés — GARDE DE RÔLE (menu masqué si le
 *      rôle n'y figure pas : ex. « Gestion Utilisateurs » caché au
 *      RESPONSABLE_SERVICE alors que ses autorisations API /api/utilisateurs
 *      existent côté serveur selon la matrice 14/12) ;
 *   2. SURCHARGE EXPLICITE : une surcharge enregistrée par l'administrateur
 *      dans « Accès & Permissions » étend la visibilité d'INTERFACE au-delà
 *      de la baseline de rôle — « chaque utilisateur suit le niveau d'accès
 *      accordé ou enregistré par l'administrateur » (ex. « Gestion
 *      Utilisateurs : Consultation » posée à un Responsable de service :
 *      le menu devient visible, en lecture seule) ;
 *   3. niveaux EFFECTIFS de la matrice individuelle (mes-permissions) :
 *      module « Aucun accès » = masqué (surcharge individuelle de restriction ;
 *      le niveau effectif reste l'arbitre final, même sur une cellule
 *      surchargée).
 *
 * MODULE CLIENT : importe lucide-react (composants d'icônes) — NE PAS
 * l'importer depuis le runtime Edge (src/proxy.ts) ni depuis un module pur.
 * ────────────────────────────────────────────────────────────────────────── */

import {
  LayoutDashboard, Inbox, Wrench, Calculator, Brain, MessageCircle,
  FileText, Globe, FileBarChart,
  Heart, Stethoscope, Building2, Zap, HeartPulse, Shield, Users,
  TrendingUp, Gauge, LifeBuoy, ShieldCheck, Mail,
} from 'lucide-react';
import type { NiveauPermission } from './modules-permissionnables';

export type View = 'direction' | 'dossiers' | 'technique' | 'comptabilite' | 'import' | 'reporting' | 'ia' | 'chat' | 'portail' | 'assures' | 'prestataires' | 'societes' | 'utilisateurs' | 'permissions' | 'profil' | 'configuration' | 'sante' | 'journal' | 'kpi-collaborateurs' | 'ma-performance' | 'messagerie' | 'aide';

export interface ItemNavigation {
  key: View;
  label: string;
  icon: typeof LayoutDashboard;
  badge?: string;
  section?: string;
  /** Rôles autorisés à voir le menu (garde de rôle — niveau 1 du filtrage). */
  roles: string[];
}

// ─── Deux niveaux d'administration (cahier des charges) ────────────────────
// ADMINISTRATEUR : administration technique et fonctionnelle globale (toutes
// les vues + Accès & Permissions). DIRECTION_GENERALE : vision transversale
// en CONSULTATION (circuit, gestion, finance, journal, utilisateurs) ; ses
// écritures restent refusées côté serveur (baseline Edge readOnly + matrice).
// La Configuration Bots et le Portail Client restent hors périmètre DG.
export const allNavItems: ItemNavigation[] = [
  { key: 'direction', label: 'Direction Générale', icon: LayoutDashboard, section: 'PILOTAGE', roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE'] },
  { key: 'import', label: 'Accueil', icon: Inbox, section: 'TRAITEMENT', roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'ACCUEIL'] },
  { key: 'dossiers', label: 'Table des Dossiers', icon: FileText, section: 'PILOTAGE', roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'ACCUEIL', 'TECHNIQUE', 'COMPTABILITE', 'SANTE', 'RESPONSABLE_SERVICE'] },
  // Vue Kanban SUPPRIMÉE (circuit cible) — la vue Liste + le détail dossier
  // sont les seules voies de consultation et de changement de statut.
  { key: 'technique', label: 'Service Technique', icon: Wrench, section: 'TRAITEMENT', roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'TECHNIQUE', 'RESPONSABLE_SERVICE'] },
  { key: 'comptabilite', label: 'Outils Comptabilité', icon: Calculator, section: 'TRAITEMENT', roles: ['ADMINISTRATEUR', 'COMPTABILITE'] },
  // Reporting pour le RESPONSABLE_SERVICE (audit permissions 18/12/2026,
  // incohérence I-5) : la matrice (14/12, périmètre DG = RS) accorde au
  // responsable la CONSULTATION des rapports — le pare-feu Edge l'admet déjà
  // (readOnly sur /api/reporting) mais le menu lui était caché (§3 cahier :
  // « consultation des indicateurs nécessaires »).
  { key: 'reporting', label: 'Reporting', icon: FileBarChart, section: 'FINANCE', roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'COMPTABILITE', 'RESPONSABLE_SERVICE'] },

  { key: 'assures', label: 'Assurés', icon: Heart, section: 'GESTION', roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'ACCUEIL', 'TECHNIQUE', 'COMPTABILITE', 'SANTE'] },
  { key: 'prestataires', label: 'Prestataires', icon: Stethoscope, section: 'GESTION', roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'ACCUEIL', 'TECHNIQUE', 'COMPTABILITE', 'SANTE'] },
  { key: 'societes', label: 'Sociétés Client', icon: Building2, section: 'GESTION', roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'TECHNIQUE', 'SANTE', 'COMPTABILITE'] },
  // Contrôle Santé ouvert au RESPONSABLE_SERVICE (I-5) : supervision du
  // contrôle médical — le Edge admet déjà RS sur /api/controle-medical en
  // écriture (matrice 14/12 : module « sante » = MODIFICATION).
  { key: 'sante', label: 'Contrôle Santé', icon: HeartPulse, badge: 'Santé', section: 'SANTE', roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'SANTE', 'RESPONSABLE_SERVICE'] },
  // Gestion Utilisateurs : menu MASQUÉ au RESPONSABLE_SERVICE (Règle n° 1) —
  // le fait que les menus soient cachés ne supprime PAS les autorisations
  // API prévues par la matrice (DG = RS sur /api/utilisateurs) ; c'est la
  // visibilité d'INTERFACE qui est bornée ici, séparément des droits API.
  // EXCEPTION : une surcharge EXPLICITE de l'administrateur (ex.
  // « Consultation » posée à un RS précis) rend le menu visible pour ce
  // compte — filtrerNavigation, niveau 2 — la décision enregistrée suit.
  { key: 'utilisateurs', label: 'Gestion Utilisateurs', icon: Users, section: 'CONFIGURATION', roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE'] },
  { key: 'permissions', label: 'Accès & Permissions', icon: ShieldCheck, section: 'CONFIGURATION', roles: ['ADMINISTRATEUR'] },
  { key: 'configuration', label: 'Configuration Bots', icon: Zap, section: 'CONFIGURATION', roles: ['ADMINISTRATEUR'] },
  // Journal de Bord pour le RESPONSABLE_SERVICE (I-5) : « consultation des
  // historiques » (§3 cahier) — le Edge l'admet déjà en lecture readOnly sur
  // /api/historique-parametres ; la purge reste ADMINISTRATION (matrice Node).
  { key: 'journal', label: 'Journal de Bord', icon: Shield, section: 'CONFIGURATION', roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE'] },
  // ─── Module KPI — Performance des collaborateurs ─────────────────────────
  // ADMINISTRATEUR (global + paramétrage) ; DIRECTION_GENERALE (consultation
  // globale, R1) ; RESPONSABLE_SERVICE (portée forcée côté serveur à son
  // service, R2 — l'UI n'affiche que son service, la garde est serveur).
  // ─── Service de messagerie (30/12/2026) ──────────────────────────────────
  // ADMINISTRATEUR : administration complète (modes de livraison, serveurs
  // SMTP, file d'attente, rapports) ; DIRECTION_GENERALE : consultation
  // (supervision seule — écritures refusées au Edge, module « messagerie »).
  { key: 'messagerie', label: 'Messagerie & Notifications', icon: Mail, section: 'CONFIGURATION', roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE'] },
  { key: 'kpi-collaborateurs', label: 'Performance des collaborateurs', icon: TrendingUp, section: 'CONFIGURATION', roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE'] },
  // « Mon tableau de bord » — espace personnel de CHAQUE utilisateur (vues
  // internes uniquement, Direction Générale incluse) : le serveur mesure
  // toujours l'utilisateur authentifié (JWT), propre à chacun.
  { key: 'ma-performance', label: 'Mon tableau de bord', icon: Gauge, section: 'PILOTAGE', roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE', 'ACCUEIL', 'TECHNIQUE', 'COMPTABILITE', 'SANTE'] },
  // Intelligence IA + Assistant IA ouverts au RESPONSABLE_SERVICE (I-5) :
  // outils transverses — le Edge l'admet déjà (readOnly /api/ia, /api/assistant
  // roles) ; le menu seul lui était caché.
  { key: 'ia', label: 'Intelligence IA', icon: Brain, badge: 'IA', section: 'IA', roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'ACCUEIL', 'TECHNIQUE', 'COMPTABILITE', 'SANTE', 'RESPONSABLE_SERVICE'] },
  { key: 'chat', label: 'Assistant IA', icon: MessageCircle, badge: 'Questions', section: 'IA', roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'ACCUEIL', 'TECHNIQUE', 'COMPTABILITE', 'SANTE', 'RESPONSABLE_SERVICE'] },
  { key: 'portail', label: 'Portail Client', icon: Globe, badge: 'Demo', section: 'CLIENT', roles: ['ADMINISTRATEUR', 'ACCUEIL', 'TECHNIQUE', 'COMPTABILITE', 'SANTE'] },
  // Aide & prise en main : visible de TOUS les rôles internes — un nouvel
  // utilisateur y trouve la navigation, le circuit d'un dossier, le rôle de
  // chaque module et le glossaire (aucune page d'aide n'existait avant).
  { key: 'aide', label: 'Aide & Prise en main', icon: LifeBuoy, section: 'AIDE', roles: ['ADMINISTRATEUR', 'DIRECTION_GENERALE', 'RESPONSABLE_SERVICE', 'ACCUEIL', 'TECHNIQUE', 'COMPTABILITE', 'SANTE'] },
];

// ─── Filtrage de la navigation (fonction PURE, partagée coque ↔ tests) ───────

/**
 * Menus visibles pour un rôle, ses niveaux EFFECTIFS et ses surcharges brutes.
 *
 * 1. Le niveau effectif arbitre ENFIN : « Aucun accès » = masqué, même sur
 *    une cellule surchargée (une surcharge AUCUN ne rend jamais visible).
 * 2. Baseline de rôle (`roles`) : le menu est visible si le rôle y figure.
 * 3. Décision EXPLICITE de l'administrateur : une surcharge enregistrée dans
 *    « Accès & Permissions » étend la visibilité d'INTERFACE au-delà de la
 *    baseline de rôle — « chaque utilisateur suit le niveau d'accès accordé
 *    ou enregistré » (ex. « Gestion Utilisateurs : Consultation » pour un
 *    Responsable de service, dont le menu reste masqué tant qu'aucune
 *    surcharge n'existe — Règle n° 1).
 *
 * `niveaux` null (matrice pas encore chargée / échec du premier chargement) :
 * dégradation contrôlée sur la baseline de rôle seul — les surcharges ne
 * sont jamais étendues (jamais de menu fantôme ; le hook charge niveaux et
 * surcharges ENSEMBLE, l'état « surcharge sans niveaux » est de toute façon
 * impossible).
 */
export function filtrerNavigation(
  role: string | null,
  niveaux: Record<string, NiveauPermission> | null,
  surcharges: Record<string, NiveauPermission> | null,
): ItemNavigation[] {
  if (!role) return [];
  return allNavItems.filter(item => {
    // 1. Le niveau effectif arbitre (« Aucun accès » = masqué).
    if (niveaux && niveaux[item.key] === 'AUCUN') return false;
    // 2. Baseline de rôle.
    if (item.roles.includes(role)) return true;
    // 3. Décision explicite (matrice chargée requise — jamais de menu fantôme).
    return niveaux !== null && surcharges !== null && surcharges[item.key] !== undefined;
  });
}
