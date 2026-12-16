export default defineTask({
  meta: { name: 'db:seed' },
  run() {
    return { result: 'seeded' }
  },
})
