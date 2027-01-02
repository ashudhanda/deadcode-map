import type { CodegenConfig } from '@graphql-codegen/cli';
const config: CodegenConfig = {
  schema: 'schema.graphql',
  config: { note: './src/plugin.js' },
  generates: { 'src/generated.ts': { plugins: ['typescript'] } },
};
export default config;
