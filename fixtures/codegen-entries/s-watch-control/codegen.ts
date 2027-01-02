import type { CodegenConfig } from '@graphql-codegen/cli';
const config: CodegenConfig = {
  schema: 'schema.graphql',
  watch: ['./src/plugin.js'],
  watchPattern: './src/plugin.js',
  generates: { 'src/generated.ts': { plugins: ['typescript'] } },
};
export default config;
