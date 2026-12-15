export const config = {
  services: {
    api: { root: 'apps/api', entrypoint: 'src/main.ts', buildCommand: 'node ci/build-api.js' },
    backend: { root: 'backend', entrypoint: 'main:app' },
  },
};
