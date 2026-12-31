import { defineConfig } from 'cypress';
export default defineConfig({ e2e: { supportFile: 'cypress/support/custom.js', specPattern: ['checks/**/*.check.js'], excludeSpecPattern: '**/skip.check.js' } });
