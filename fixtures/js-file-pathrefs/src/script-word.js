// Dead: the package.json script below names this file's bare name as
// one word of a longer command (`node script-word.js`), run from the
// package root — it does not resolve to this file under src/ (batch
// 31). A bare filename preceded by a space is a command word, never a
// file reference, so this file is SAFE.
export function scriptWordFn() {
  return 'named in a script command, never referenced by path';
}
