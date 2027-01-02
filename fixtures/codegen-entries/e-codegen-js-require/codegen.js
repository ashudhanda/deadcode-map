module.exports = {
  schema: 'schema.graphql',
  require: ['./src/plugin.js'],
  generates: { 'src/generated.ts': { plugins: ['typescript'] } },
};
