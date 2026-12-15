export const shared = {
  buildCommand: 'node imported-build.js',
  functions: { 'api/task.js': { installCommand: 'node imported-fn.js' } },
};
export const INSTALL = 'node imported-const.js';
export const unusedShared = { devCommand: 'node unused-imported.js' };
