export default {
  schema: 'schema.graphql',
  generates: { 'src/generated.ts': { plugins: ['./src/plugin'] } },
};
