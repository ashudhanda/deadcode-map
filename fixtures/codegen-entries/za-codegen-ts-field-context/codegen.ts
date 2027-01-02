import type { CodegenConfig } from '@graphql-codegen/cli';
const config: CodegenConfig = {
  schema: 'schema.graphql',
  config: { fieldContextTypes: ['User.foo#./src/plugin.js#plugin'] },
  generates: { 'src/generated.ts': { plugins: ['typescript'] } },
};
export default config;
