export function liveHelper() {
  return 'used in App.vue'
}

export function deadImport() {
  return 'imported by App.vue but never referenced'
}
