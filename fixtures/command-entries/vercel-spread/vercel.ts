const base = {
  buildCommand: 'node spread-build.js',
  installCommand: 'node spread-install.js',
  ignoreCommand: 'node overridden.js',
  functions: { 'api/task.js': { installCommand: 'node spread-fn.js' } },
};
const unused = { buildCommand: 'node unused-base.js' };
export const config = {
  ...base,
  devCommand: 'node spread-dev.js',
  ignoreCommand: 'node live-ignore.js',
};
