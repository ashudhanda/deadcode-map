import { defineConfig } from '@mikro-orm/postgresql';
export default defineConfig({
  seeder: { pathTs: './db/seed-data', glob: '!(*.d).{js,ts}' },
});
