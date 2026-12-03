// Non-exported enum, iterated with for...in by a live function.
enum Local {
  A = 'a',
  B = 'b',
}

export function showLocal(): void {
  for (const k in Local) {
    console.log(k, Local[k]);
  }
}
