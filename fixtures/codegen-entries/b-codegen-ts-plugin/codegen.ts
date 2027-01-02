import type { CodegenConfig } from '@graphql-codegen/cli';
const config: CodegenConfig = {
  schema: 'schema.graphql',
  generates: { 'src/generated.ts': { plugins: ['./src/plugin.js'] } },
};
export default config;
