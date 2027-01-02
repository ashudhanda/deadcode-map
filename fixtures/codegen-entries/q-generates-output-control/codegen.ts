import type { CodegenConfig } from '@graphql-codegen/cli';
const config: CodegenConfig = {
  schema: 'schema.graphql',
  generates: { './src/plugin.js': { plugins: ['typescript'] } },
};
export default config;
