import type { CodegenConfig } from '@graphql-codegen/cli';
const config: CodegenConfig = {
  schema: './src/plugin.js',
  generates: { 'src/generated.ts': { plugins: ['typescript'] } },
};
export default config;
