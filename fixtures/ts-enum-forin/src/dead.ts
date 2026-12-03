// Non-exported enum, never referenced anywhere.
enum Dead {
  X = 'x',
  Y = 'y',
}

export function useDead(): void {
  console.log('hi');
}
