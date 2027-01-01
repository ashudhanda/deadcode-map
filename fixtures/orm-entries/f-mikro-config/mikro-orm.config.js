import { defineConfig } from '@mikro-orm/postgresql';
export default defineConfig({
  entitiesTs: ['./src/entities'],
  migrations: { pathTs: './db/migrate-data' },
  seeder: { pathTs: './db/seed-data', defaultSeeder: 'DatabaseSeeder' },
});
