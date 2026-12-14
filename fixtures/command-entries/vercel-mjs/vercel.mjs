const build = 'node var-tool.js';
export const config = {
  buildCommand: build,
  devCommand: process.env.CI ? 'node ci-tool.js' : 'node local-tool.js',
  installCommand: 'node ' + 'concat-tool.js',
};
