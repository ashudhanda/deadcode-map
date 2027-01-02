import type { CodegenConfig } from '@graphql-codegen/cli';
import { configHelper } from './src/config-helper.js';
const config: CodegenConfig = {
  schema: 'schema.graphql',
  generates: { 'src/generated.ts': { plugins: ['typescript'] } },
  config: { scalars: { DateTime: configHelper() } },
};
export default config;
