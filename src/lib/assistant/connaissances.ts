// ─── Référentiel de connaissances métier de l'assistant (déterministe) ───────
//
// Source de vérité des explications que l'assistant peut donner sur les
// statuts, les délais cibles et les blocages courants. 100 % statique et
// testable : aucune donnée de la base, aucun LLM — l'assistant explique le
// workflow, il ne l'invente pas.
//
// Sources : src/lib/statuts.ts (libellés), src/lib/kpi-queries.ts (findRetards
// = seuils), src/lib/circuit-dossiers.ts (verrou après transmission), DIC =
// DicDemande (statuts.ts DIC_STATUTS).

export interface ConnaissanceStatut {
  valeur: string;
  label: string;
  /** Ce que signifie ce statut dans le circuit */
  description: string;
  /** Étape suivante attendue du circuit */
  etapeSuivante: string;
  /** Délai cible en jours (aligné sur findRetards) */
  delaiCibleJours: number;
}

export const STATUTS_CONNU: ConnaissanceStatut[] = [
  {
    valeur: 'RECU',
    label: 'Reçu',
    description:
      'Le dossier vient d\u2019être enregistré par l\u2019Accueil (création manuelle ou import). Il attend sa vérification administrative (pièces, assuré, actes).',
    etapeSuivante: 'Vérification par l\u2019Accueil, puis transmission vers le Contrôle Santé (analyse médicale).',
    delaiCibleJours: 5,
  },
  {
    valeur: 'EN_ANALYSE',
    label: 'En analyse',
    description:
      'Le dossier est au Contrôle Santé : vérification assuré/actes/plafonds et analyse médicale, avec saisie des montants validés.',
    etapeSuivante: 'Validation, ou demande d\u2019informations complémentaires (DIC), ou rejet.',
    delaiCibleJours: 10,
  },
  {
    valeur: 'VALIDE',
    label: 'Validé',
    description:
      'Le contrôle médical a validé les montants. Le dossier attend son transfert au circuit comptable.',
    etapeSuivante: 'Transmission à la Comptabilité (statut « En comptabilité »).',
    delaiCibleJours: 5,
  },
  {
    valeur: 'EN_COMPTABILITE',
    label: 'En comptabilité',
    description:
      'La Comptabilité traite le dossier : rapprochement des factures, appel de fonds, préparation du paiement.',
    etapeSuivante: 'Passage en paiement (ou retour officiel en cas d\u2019anomalie).',
    delaiCibleJours: 5,
  },
  {
    valeur: 'EN_PAIEMENT',
    label: 'En paiement',
    description: 'Le dossier est en phase de règlement (appel de fonds en attente ou en cours de paiement).',
    etapeSuivante: 'Paiement effectif (statut « Payé »).',
    delaiCibleJours: 5,
  },
  {
    valeur: 'PAYE',
    label: 'Payé',
    description: 'Le dossier est réglé : fin du circuit. Aucune action attendue.',
    etapeSuivante: '— (statut terminal).',
    delaiCibleJours: 0,
  },
  {
    valeur: 'REJETE',
    label: 'Rejeté',
    description:
      'Le dossier a été rejeté (décision REJETE : non-conformité, plafond épuisé, acte non couvert…). La décision est tracée dans l\u2019historique du dossier.',
    etapeSuivante: '— (statut terminal).',
    delaiCibleJours: 0,
  },
];

export function connaissanceStatut(valeur: string): ConnaissanceStatut | undefined {
  return STATUTS_CONNU.find((s) => s.valeur === valeur.toUpperCase());
}

// ─── Blocages courants du circuit ────────────────────────────────────────────

export interface ConnaissanceBlocage {
  cle: string;
  /** Mots-clés déclencheurs (comparaison accent-insensible) */
  motsCles: string[];
  titre: string;
  explication: string;
  /** Ce que l'utilisateur peut concrètement faire */
  action: string;
}

export const BLOCAGES_CONNU: ConnaissanceBlocage[] = [
  {
    cle: 'PIECES_MANQUANTES',
    motsCles: ['piece manquante', 'pieces manquantes', 'justificatif', 'justificatifs', 'sans piece'],
    titre: 'Pièces justificatives manquantes',
    explication:
      'Un dossier en cours sans aucun justificatif joint est signalé par les contrôles automatiques : il ne peut pas avancer dans le circuit sans pièces.',
    action:
      'Ouvrir le dossier, onglet Justificatifs, demander les pièces au prestataire ou à l\u2019assuré puis transmettre. La question « dossiers sans justificatif » du catalogue liste ceux de votre périmètre.',
  },
  {
    cle: 'DIC_EN_ATTENTE',
    motsCles: ['dic', 'demande d informations', 'informations complementaires', 'dic en attente'],
    titre: 'DIC — demande d\u2019informations complémentaires',
    explication:
      'Une DIC bloque le dossier en analyse : le service destinataire (médical ou gestionnaire) doit répondre. Une nouvelle DIC après une réponse incomplète ouvre un nouveau numéro sans écraser l\u2019historique.',
    action:
      'Consulter les DIC en attente (onglet dossiers ou question catalogue), relancer le destinataire ; la réponse se saisit sur la DIC elle-même.',
  },
  {
    cle: 'VERROU_TRANSMISSION',
    motsCles: ['verrouille', 'verrou', 'plus modifier', 'transmis', 'bloque modification', 'bloque', 'bloquee', 'peut plus modifier'],
    titre: 'Verrou après transmission',
    explication:
      'Une fois le dossier transmis à l\u2019étape suivante, le transmetteur ne peut plus le modifier : l\u2019écriture passe au destinataire. C\u2019est la règle d\u2019imputation du circuit (fail-closed côté API).',
    action:
      'Si une correction est nécessaire : demander un RETOUR OFFICIEL au service destinataire — le retour rétablit vos droits d\u2019écriture.',
  },
  {
    cle: 'RETOUR_OFFICIEL',
    motsCles: ['retour', 'retourne', 'renvoye', 'retour officiel'],
    titre: 'Retour officiel au service',
    explication:
      'Le service destinataire peut retourner officiellement un dossier au service émetteur (anomalie, pièce, calcul). Le retour est tracé et rétablit l\u2019écriture côté émetteur.',
    action: 'Traiter la cause du retour puis retransmettre ; l\u2019historique du dossier conserve toute la chaîne.',
  },
  {
    cle: 'REJET_ADMINISTRATIF',
    motsCles: ['rejet', 'rejete', 'refus', 'refuse'],
    titre: 'Rejet administratif',
    explication:
      'Le rejet est une décision tracée (qui, quand, motif). Un dossier rejeté est terminal : un nouveau dossier est nécessaire si la demande reste fondée.',
    action: 'Consulter la décision dans l\u2019historique du dossier ; vérifier les pièces/plafonds avant toute nouvelle demande.',
  },
  {
    cle: 'PLAFOND',
    motsCles: ['plafond', 'plafonds', 'depassement', 'equirepartition'],
    titre: 'Plafonds individuels',
    explication:
      'Chaque bénéficiaire dispose d\u2019un plafond annuel (valeur dédiée de la société ou défaut général). La consommation réelle est calculée sur les dossiers PAYÉS de la fenêtre annuelle canonique, l\u2019engagé sur les dossiers en circuit.',
    action: 'La question « plafonds en tension » du catalogue Direction liste les sociétés les plus proches de leur plafond.',
  },
  {
    cle: 'ANOMALIES',
    motsCles: ['anomalie', 'anomalies', 'doublon', 'doublons', 'incoherence', 'incoherences'],
    titre: 'Anomalies ISA / Comptabilité',
    explication:
      'Les contrôles automatiques détectent les retards, anomalies, doublons de factures, incohérences ISA/Comptabilité et pièces manquantes. Une anomalie suit un cycle de traitement tracé (détection → prise en charge → correction → décision → clôture).',
    action: 'Onglet Alertes / Suivi des anomalies : prise en charge puis correction, avec journal apposé.',
  },
];

export function trouverBlocage(texteNormalise: string): ConnaissanceBlocage | undefined {
  // texteNormalise : minuscules, accents retirés (cf. nlu.normaliserTexte)
  return BLOCAGES_CONNU.find((b) => b.motsCles.some((m) => texteNormalise.includes(m)));
}

/** Délais cibles par statut (aligné findRetards — source unique). */
export function delaiCible(valeurStatut: string): number | undefined {
  return connaissanceStatut(valeurStatut)?.delaiCibleJours;
}
