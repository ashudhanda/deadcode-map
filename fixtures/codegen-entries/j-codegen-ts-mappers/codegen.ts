import type { CodegenConfig } from '@graphql-codegen/cli';
const config: CodegenConfig = {
  schema: 'schema.graphql',
  generates: { 'src/generated.ts': { plugins: ['typescript-resolvers'],
    config: { mappers: { User: './src/plugin.js#plugin' } } } },
};
export default config;
