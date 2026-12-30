export class C {
  get(k: string): string;
  get(k: number): number;
  get(k: string | number) { return k; }
}
