export default defineNuxtConfig({
  srcDir: 'src/',
  dir: {
    pages: 'views',
  },
  imports: {
    dirs: ['~/composables/**'],
  },
  plugins: [
    { src: '~/plugins/only-config.ts', mode: 'client' },
  ],
  alias: {
    lib: './src/lib',
  },
})
