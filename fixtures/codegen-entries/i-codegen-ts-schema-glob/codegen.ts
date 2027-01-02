import type { CodegenConfig } from '@graphql-codegen/cli';
const config: CodegenConfig = {
  schema: './src/schema/*.js',
  generates: { 'src/generated.ts': { plugins: ['typescript'] } },
};
export default config;
