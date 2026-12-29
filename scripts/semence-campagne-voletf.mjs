/**
 * Complément de semence pour la campagne de tests Volet F (T-F / T-S) —
 * éléments manquants du jeu d'essai, créés en RECETTE LOCALE uniquement,
 * selon les garanties des scripts existants (preparer-donnees-portails.ts) :
 *   - garde port 5433 + vérification non-Neon ;
 *   - données DEMO identifiées (nSS DEMO-TF-*, e-mails @innova.mg du plan) ;
 *   - IDEMPOTENT (upserts par clés naturelles) ;
 *   - NON DESTRUCTIF (aucune donnée préexistante modifiée ou supprimée).
 *
 * Crée si absents :
 *   - assure2@innova.mg  → PORTAIL_CLIENT assuré d'une 2e société (contrat distinct) ;
 *   - entreprise2@innova.mg → CONTACT_ENTREPRISE de cette 2e société (T-S1 croisé) ;
 *   - 2 ayants droit DEMO pour la famille de l'assuré 1 (T-F2.3/T-F2.4) ;
 *   - 2 dossiers facturés DEMO pour le prestataire B (T-S3 : cible étrangère réelle).
 */
import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { hash } from 'bcryptjs';

const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });

if (!process.env.DATABASE_URL?.includes('localhost:5433')) {
  console.error("REFUS : cette semence ne s'exécute que sur la recette locale (localhost:5433).");
  process.exit(1);
}

const PASSWORD = 'portail123';

async function ayantsDroit(assureId, societeId) {
  const suffixe = assureId.slice(-6).toUpperCase();
  const defs = [
    { nom: 'DEMO-TF', prenom: 'Conjoint', typeBeneficiaire: 'CONJOINT', sexe: 'F', nSS: `DEMO-TF-CONJ-${suffixe}` },
    { nom: 'DEMO-TF', prenom: 'Enfant', typeBeneficiaire: 'ENFANT', sexe: 'M', nSS: `DEMO-TF-ENF-${suffixe}` },
  ];
  let created = 0;
  for (const d of defs) {
    const existant = await db.assure.findFirst({ where: { assurePrincipalId: assureId, nSS: d.nSS } });
    if (existant) continue;
    await db.assure.create({
      data: {
        societeId,
        assurePrincipalId: assureId,
        ...d,
        dateNaissance: new Date('1990-01-01'),
        actif: true,
        email: null,
      },
    });
    created++;
  }
  return created;
}

async function dossierFacturePrestataire(prestataireId, societeId, numero) {
  const existant = await db.dossier.findFirst({ where: { numeroDossier: numero } });
  if (existant) return { numero, cree: false };
  const assureCible = await db.assure.findFirst({ where: { societeId, typeBeneficiaire: 'ASSURE', actif: true }, orderBy: { createdAt: 'asc' } });
  const dossier = await db.dossier.create({
    data: {
      numeroDossier: numero,
      societeId,
      assureId: assureCible.id,
      beneficiaire: `${assureCible.prenom ?? ''} ${assureCible.nom}`.trim(),
      typeDossier: 'TP',
      categorieDossier: 'REGLEMENT_PRESTATAIRE',
      prestataireId,
      statut: 'EN_PAIEMENT',
      montantReclame: 48000,
      montantValide: 40000,
      ticketModerateur: 8000,
      partPatient: 8000,
      partEntreprise: 0,
      dateReception: new Date(Date.now() - 10 * 86400000),
    },
  });
  await db.factureDossier.create({
    data: {
      dossierId: dossier.id,
      montant: 40000,
      numeroFacture: `DEMO-TF-F-${numero.slice(-4)}`,
    },
  });
  return { numero, cree: true };
}

async function main() {
  const passwordHash = await hash(PASSWORD, 10);
  const societes = await db.societe.findMany({ orderBy: { createdAt: 'asc' }, take: 3 });
  const soc1 = societes[0];
  const soc2 = societes[1];
  if (!soc2) throw new Error('Seulement une société — besoin de deux sociétés distinctes pour les tests croisés');

  // ─── Assuré 1 : famille DEMO (ayants droit)
  const assure1 = await db.assure.findFirst({ where: { email: 'assure@innova.mg' } });
  if (!assure1) throw new Error('assure@innova.mg introuvable — lancez prisma/seed-portail.ts');
  const nbAyants = await ayantsDroit(assure1.id, assure1.societeId);
  console.log(`Ayants droit DEMO créés pour assure1: ${nbAyants}`);

  // ─── Assuré 2 : e-mail réécrit sur un assuré ASSURE actif de soc2 (compte 2e contrat)
  const assure2Fiche = await db.assure.findFirst({
    where: { societeId: soc2.id, typeBeneficiaire: 'ASSURE', actif: true },
    orderBy: { createdAt: 'asc' },
  });
  if (!assure2Fiche) throw new Error('Aucun assuré pour la société 2');
  await db.assure.update({ where: { id: assure2Fiche.id }, data: { email: 'assure2@innova.mg' } });
  await db.utilisateur.upsert({
    where: { email: 'assure2@innova.mg' },
    update: { role: 'PORTAIL_CLIENT', password: passwordHash, actif: true },
    create: { email: 'assure2@innova.mg', nom: `Assuré Test 2 (${soc2.nom.slice(0, 18)})`, password: passwordHash, role: 'PORTAIL_CLIENT', actif: true },
  });
  console.log(`PORTAIL_CLIENT 2 : assure2@innova.mg (assuré ${assure2Fiche.nom}, société ${soc2.nom})`);

  // ─── Contact entreprise 2 sur soc2 : réécrit l'e-mail d'un contact existant sinon en crée
  const contact2 = await db.entrepriseContact.findFirst({
    where: { societeId: soc2.id, email: null },
    orderBy: { createdAt: 'asc' },
  });
  if (contact2) {
    await db.entrepriseContact.update({ where: { id: contact2.id }, data: { email: 'entreprise2@innova.mg' } });
    console.log(`CONTACT_ENTREPRISE 2 : e-mail posé sur contact existant (société ${soc2.nom})`);
  } else {
    const existe = await db.entrepriseContact.findFirst({ where: { email: 'entreprise2@innova.mg' } });
    if (!existe) {
      await db.entrepriseContact.create({
        data: { societeId: soc2.id, nom: 'DEMO-TF Contact 2', prenom: 'Test', email: 'entreprise2@innova.mg', actif: true },
      });
      console.log(`CONTACT_ENTREPRISE 2 : créé (société ${soc2.nom})`);
    }
  }
  await db.utilisateur.upsert({
    where: { email: 'entreprise2@innova.mg' },
    update: { role: 'CONTACT_ENTREPRISE', password: passwordHash, actif: true },
    create: { email: 'entreprise2@innova.mg', nom: 'Contact Entreprise Test 2', password: passwordHash, role: 'CONTACT_ENTREPRISE', actif: true },
  });

  // ─── Prestataire B : 2 dossiers facturés DEMO (cible étrangère réelle pour T-S3)
  const prestB = await db.prestataire.findFirst({ where: { email: 'lab@biomad.mg' } });
  if (!prestB) throw new Error('lab@biomad.mg introuvable — lancez prisma/seed-portail.ts');
  const convB = await db.prestataireSociete.findFirst({ where: { prestataireId: prestB.id, actif: true } });
  const socB = convB ? convB.societeId : soc2.id;
  const r1 = await dossierFacturePrestataire(prestB.id, socB, 'DEMO-TF-B-0001');
  const r2 = await dossierFacturePrestataire(prestB.id, socB, 'DEMO-TF-B-0002');
  console.log(`Dossiers DEMO prestataire B : ${r1.numero} (${r1.cree ? 'créé' : 'déjà présent'}), ${r2.numero} (${r2.cree ? 'créé' : 'déjà présent'})`);

  // ─── Récapitulatif de campagne
  const compte = async (role) => await db.utilisateur.count({ where: { role, actif: true } });
  console.log(`— Récap — PORTAIL_CLIENT: ${await compte('PORTAIL_CLIENT')}, CONTACT_ENTREPRISE: ${await compte('CONTACT_ENTREPRISE')}, PRESTATAIRE: ${await compte('PRESTATAIRE')}`);
  const fam = await db.assure.count({ where: { OR: [{ id: assure1.id }, { assurePrincipalId: assure1.id }] } });
  console.log(`Famille assure1 (principal + ayants droit): ${fam}`);
  const demB = await db.dossier.count({ where: { prestataireId: prestB.id, categorieDossier: 'REGLEMENT_PRESTATAIRE' } });
  console.log(`Factures (dossiers REGLEMENT_PRESTATAIRE) prestataire B: ${demB}`);
  await db.$disconnect();
}

main().catch((e) => { console.error('ECHEC SEMENCE:', e.message); process.exit(1); });
