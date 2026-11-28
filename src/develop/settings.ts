// Redigeringsinnstillinger og definisjon av glidere. Utvides i trinn 4b (WB, kontrast, høylys …).

export interface DevelopSettings {
  /** Eksponering i EV (stopp). 0 = uendret. */
  exposure: number;
}

export const DEFAULT_SETTINGS: Readonly<DevelopSettings> = Object.freeze({
  exposure: 0,
});

export interface SliderDef {
  key: keyof DevelopSettings;
  label: string;
  min: number;
  max: number;
  step: number;
  format: (value: number) => string;
}

const signed = (v: number, decimals: number): string =>
  `${v > 0 ? "+" : v < 0 ? "−" : "±"}${Math.abs(v).toFixed(decimals).replace(".", ",")}`;

export const SLIDER_GROUPS: { title: string; sliders: SliderDef[] }[] = [
  {
    title: "Tone",
    sliders: [
      { key: "exposure", label: "Eksponering", min: -5, max: 5, step: 0.01, format: (v) => `${signed(v, 2)} EV` },
    ],
  },
];

export function cloneDefaults(): DevelopSettings {
  return { ...DEFAULT_SETTINGS };
}
