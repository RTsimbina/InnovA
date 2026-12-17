/**
 * post-audit-completude.ts — Recalcul de la complétude APRÈS correction, avec
 * le module métier réel (src/lib/completude-dossier.ts), comparé à l'état AVANT
 * reconstruit depuis le backup JSON. Vérifie aussi le journal d'audit.
 * LECTURE SEULE.
 */
import { db } from '../src/lib/db';
import { calculerCompletude, type DossierPourCompletude } from '../src/lib/completude-dossier';
import { parserHistorique } from '../src/lib/historique-dossier';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const OUT = process.env.OUT_DIR ?? '/home/z/my-project/download/rapport-completude-dossiers';
const BACKUP = process.argv.find(a => a.startsWith('--backup='))?.split('=')[1];
const OPERATION = process.argv.find(a => a.startsWith('--operation='))?.split('=')[1];

function objet(d: any, remplace?: Record<string, unknown>): DossierPourCompletude {
  const base = {
    statut: d.statut, beneficiaire: d.beneficiaire, categorieDossier: d.categorieDossier,
    source: d.source, numeroDemande: d.numeroDemande, numeroTP: d.numeroTP, numeroFacture: d.numeroFacture,
    nombreFactures: d.nombreFactures, montantReclame: d.montantReclame, montantPaye: d.montantPaye,
    dateSoins: d.dateSoins, prestataireLegacy: d.prestataireLegacy, moyenPaiement: d.moyenPaiement,
    datePaiement: d.datePaiement, referencePaiement: d.referencePaiement,
    nSS: d.nSS, societe: d.societe ? { nom: d.societe.nom } : null,
    assure: d.assure ? { nom: d.assure.nom, prenom: d.assure.prenom } : null,
    prestataire: d.prestataire ? { nom: d.prestataire.nom } : null,
    gestionnaireAccueil: d.gestionnaireAccueil ? { nom: d.gestionnaireAccueil.nom } : null,
    gestionnaireTechnique: d.gestionnaireTechnique ? { nom: d.gestionnaireTechnique.nom } : null,
    gestionnaireCompta: d.gestionnaireCompta ? { nom: d.gestionnaireCompta.nom } : null,
    createur: d.createur ? { nom: d.createur.nom } : null,
    factures: [], historiqueParsed: parserHistorique(d.historique),
    ...remplace,
  };
  return base as unknown as DossierPourCompletude;
}

function resume(c: ReturnType<typeof calculerCompletude>) {
  return {
    pourcentage: Math.round(c.tauxCompletude ?? 0),
    renseigne: c.compteurs.renseigne, aRenseigner: c.compteurs.aRenseigner,
    aVerifier: c.compteurs.aVerifier, nonApplicable: c.compteurs.nonApplicable,
  };
}

async function main() {
  const backup = Object.fromEntries((JSON.parse(readFileSync(BACKUP!, "utf8")) as any[]).map((r) => [r.id, r])) as Record<string, any>;
  const ids = Object.keys(backup);

  const actuels = await db.dossier.findMany({
    where: { id: { in: ids } },
    include: {
      societe: { select: { nom: true } }, assure: { select: { nom: true, prenom: true, nSS: true } },
      prestataire: { select: { nom: true } },
      gestionnaireAccueil: { select: { nom: true } }, gestionnaireTechnique: { select: { nom: true } },
      gestionnaireCompta: { select: { nom: true } }, createur: { select: { nom: true } },
    },
  });

  const resultats: unknown[] = [];
  for (const d of actuels) {
    const avant = backup[d.id];
    const cAvant = resume(calculerCompletude(objet(d, {
      beneficiaire: avant.beneficiaire,
      assure: null, nSS: avant.nSS,
      gestionnaireAccueil: null, gestionnaireTechnique: null, gestionnaireCompta: null,
    })));
    const cApres = resume(calculerCompletude(objet(d)));
    resultats.push({
      numeroDossier: d.numeroDossier, statut: d.statut,
      avant: cAvant, apres: cApres,
      champsPoses: {
        beneficiaire: d.beneficiaire, assure: d.assure?.nom ?? null, nSS: d.nSS,
        gestAccueil: d.gestionnaireAccueil?.nom ?? null, gestTechnique: d.gestionnaireTechnique?.nom ?? null,
        gestCompta: d.gestionnaireCompta?.nom ?? null,
      },
      journal: (await db.historiqueParametre.findMany({ where: { operationId: OPERATION, entiteId: d.id }, select: { champ: true, ancienneValeur: true, nouvelleValeur: true } })),
      derniereEntreeHistorique: parserHistorique(d.historique).slice(-1)[0]?.commentaire?.slice(0, 160),
    });
    console.log(`${d.numeroDossier}: ${cAvant.pourcentage}% → ${cApres.pourcentage}%  (assuré: ${d.assure?.nom ?? '—'}, accueil: ${d.gestionnaireAccueil?.nom ?? '—'})`);
  }

  // Vue globale post-correction
  const incomplets = await db.dossier.count({
    where: { OR: [{ assureId: null }, { nSS: null }, { dateSoins: null }, { prestataireId: null, prestataireLegacy: null }, { gestionnaireAccueilId: null }, { gestionnaireTechniqueId: null }, { gestionnaireComptaId: null }] },
  });
  const nbJournal = await db.historiqueParametre.count({ where: { operationId: OPERATION } });
  console.log(`dossiers incomplets restants (champs structurels): ${incomplets}`);
  console.log(`entrées du journal d'audit (opération ${OPERATION}): ${nbJournal}`);

  const rapport = { genereLe: new Date().toISOString(), operation: OPERATION, resultats, incompletsRestants: incomplets, journalTotal: nbJournal };
  const f = join(OUT, `post-audit-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  writeFileSync(f, JSON.stringify(rapport, null, 2));
  console.log('rapport:', f);
  await db.$disconnect();
}

main().catch((e) => { console.error('ECHEC :', String(e).slice(0, 1000)); process.exit(1); });
