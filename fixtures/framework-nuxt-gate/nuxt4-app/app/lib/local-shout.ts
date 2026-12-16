function shout(text: string) {
  return text + '!'
}

export function localShout() {
  return shout('local binding shadows the auto-import')
}
