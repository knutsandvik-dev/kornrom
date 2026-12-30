// Delt grensesnitt for glider-definisjoner (bryter syklisk import mellom hsl.ts og settings.ts).
export interface SliderDef<K extends string = string> {
  key: K;
  label: string;
  min: number;
  max: number;
  step: number;
  format: (value: number) => string;
  /** CSS-gradient for sporet (valgfritt), f.eks. blå→gul for temperatur. */
  track?: string;
}
