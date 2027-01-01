import { defineConfig } from 'prisma/config';
export default defineConfig({ migrations: { seed: 'node src/runner.js' } });
