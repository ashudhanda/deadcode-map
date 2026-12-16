export default defineNuxtModule({
  meta: { name: 'nested-deep' },
  setup() {
    return 'nested non-index module: never auto-registered'
  },
})
