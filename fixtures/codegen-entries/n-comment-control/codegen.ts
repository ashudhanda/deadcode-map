// plugins: ['./src/plugin.js']
import type { CodegenConfig } from '@graphql-codegen/cli';
const config: CodegenConfig = {
  schema: 'schema.graphql',
  generates: { 'src/generated.ts': { plugins: ['typescript'] } },
};
export default config;
