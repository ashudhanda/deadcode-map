export default defineNuxtConfig({
  modules: ['~~/modules/nested/config-mod'],
  plugins: ['~/plugins/nested/only-config.ts'],
  serverHandlers: [
    { route: '/api/custom', handler: './server/custom-handler.ts' },
  ],
  imports: {
    dirs: ['~/extra/**'],
  },
})
