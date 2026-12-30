export class C {
  pub() { return 1; }
  private get(k: string): string;
  private get(k: number): number;
  private get(k: string | number) { return k; }
}
