export function pageHelper() {
  return 'explicitly imported from a .vue page'
}

export function unusedPageImport() {
  return 'imported by the page but never referenced: a dead import'
}
