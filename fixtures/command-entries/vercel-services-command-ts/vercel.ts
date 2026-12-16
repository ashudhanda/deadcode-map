export const config = {
  buildCommand: 'node top-build.js',
  services: {
    worker: { root: 'apps/worker', runtime: 'container', command: 'node worker.js' },
    runner: { root: 'apps/runner', runtime: 'container', command: ['node', 'runner.js'] },
    plain: { root: 'apps/plain', command: 'node ignored.js' },
  },
};
