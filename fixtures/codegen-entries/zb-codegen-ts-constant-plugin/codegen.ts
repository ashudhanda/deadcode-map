const PLUGIN = './src/plugin.js';
import type { CodegenConfig } from '@graphql-codegen/cli';
const config: CodegenConfig = {
  schema: 'schema.graphql',
  generates: { 'src/generated.ts': { plugins: [PLUGIN] } },
};
export default config;
