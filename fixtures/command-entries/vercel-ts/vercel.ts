import type { VercelConfig } from '@vercel/config/v1';
// buildCommand: 'node commentctl.js'
export const config: VercelConfig = {
  buildCommand: 'node build-root.mjs && node ci/gen.js',
  devCommand: "node dev-server.js",
  installCommand: `node install-check.js`,
  ignoreCommand: 'node ignore-check.js',
  functions: { 'api/task.js': { installCommand: 'node fn-install.js' } },
  env: { SCRIPT_NAME: 'node envctl.js' },
  rewrites: [{ source: '/x', destination: '/node rewritectl.js' }],
};
