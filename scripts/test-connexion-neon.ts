/** Test de connexion Neon : 2 hôtes × 2 rôles, rapport du premier qui répond. */
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

const PASS = process.env.NEON_PASS!;
const HOTES = [
  'ep-wild-wind-aietkisa-pooler.c-4.us-east-1.aws.neon.tech',
  'ep-wild-wind-aietkisa.c-4.us-east-1.aws.neon.tech',
];
const ROLES = ['neondb_owner', 'webadmin'];

async function main() {
  for (const h of HOTES) {
    for (const r of ROLES) {
      const url = `postgresql://${r}:${PASS}@${h}/neondb?sslmode=require&connect_timeout=8`;
      const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
      try {
        const [dossiers, assures] = await Promise.all([db.dossier.count(), db.assure.count()]);
        console.log(`CONNECTE host=${h} role=${r} — dossiers=${dossiers} assures=${assures}`);
        await db.$disconnect();
        process.exit(0);
      } catch (e) {
        console.log(`echec host=${h} role=${r} : ${String(e).split('\n')[0].slice(0, 140)}`);
        await db.$disconnect().catch(() => {});
      }
    }
  }
  console.error('AUCUNE COMBINAISON OK');
  process.exit(1);
}
main().catch((e) => { console.error('ERREUR :', String(e).split('\n')[0]); process.exit(1); });
