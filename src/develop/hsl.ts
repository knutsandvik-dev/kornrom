// HSL-fargemikser (trinn 18): fargetone, metning og lysstyrke for åtte fargeområder.
// Innstillingene er vanlige tall-felt (hslRedHue, hslRedSat, …), så lagring, angre, kopier/lim inn,
// eksport og miniatyrer virker automatisk. Panelet viser én av tre faner om gangen.
import type { SliderDef } from "./settings";

export const HSL_COLORS = [
  { id: "Red", name: "Rød", hue: 0, css: "#e0504a" },
  { id: "Orange", name: "Oransje", hue: 30, css: "#e8913c" },
  { id: "Yellow", name: "Gul", hue: 60, css: "#e3cf45" },
  { id: "Green", name: "Grønn", hue: 120, css: "#58b85a" },
  { id: "Aqua", name: "Cyan", hue: 180, css: "#4cc3c3" },
  { id: "Blue", name: "Blå", hue: 240, css: "#4f72dd" },
  { id: "Purple", name: "Lilla", hue: 280, css: "#9a5cd6" },
  { id: "Magenta", name: "Magenta", hue: 320, css: "#d655b4" },
] as const;

export type HslColorId = (typeof HSL_COLORS)[number]["id"];
export type HslChannel = "Hue" | "Sat" | "Lum";
export type HslKey = `hsl${HslColorId}${HslChannel}`;
export type HslSettings = Record<HslKey, number>;

export const HSL_CHANNELS: readonly { id: HslChannel; label: string }[] = [
  { id: "Hue", label: "Fargetone" },
  { id: "Sat", label: "Metning" },
  { id: "Lum", label: "Lysstyrke" },
];

export const hslKey = (color: HslColorId, channel: HslChannel): HslKey => `hsl${color}${channel}`;

export const HSL_KEYS: readonly HslKey[] = HSL_CHANNELS.flatMap((ch) => HSL_COLORS.map((c) => hslKey(c.id, ch.id)));

export const HSL_DEFAULTS: HslSettings = Object.fromEntries(HSL_KEYS.map((k) => [k, 0])) as HslSettings;

const signed = (v: number): string => `${v > 0 ? "+" : v < 0 ? "−" : "±"}${Math.abs(Math.round(v))}`;

function track(color: (typeof HSL_COLORS)[number], channel: HslChannel): string {
  if (channel === "Hue") return `linear-gradient(90deg, hsl(${color.hue - 30} 70% 55%), ${color.css}, hsl(${color.hue + 30} 70% 55%))`;
  if (channel === "Sat") return `linear-gradient(90deg, #8a8a8a, ${color.css})`;
  return `linear-gradient(90deg, #1e1e1e, ${color.css}, #f2f2f2)`;
}

/** Alle 24 glidere (Fargetone ×8, Metning ×8, Lysstyrke ×8). Fanene viser én kanal om gangen. */
export const HSL_SLIDERS: SliderDef[] = HSL_CHANNELS.flatMap((ch) =>
  HSL_COLORS.map(
    (c): SliderDef => ({
      key: hslKey(c.id, ch.id),
      label: c.name,
      min: -100,
      max: 100,
      step: 1,
      format: signed,
      track: track(c, ch.id),
    }),
  ),
);

const TAB_KEY = "kornrom.hslTab.v1";

/** Faneknapper over HSL-gliderne. Kalles etter at panelet er bygget. */
export function mountHslTabs(slot: HTMLElement): void {
  const section = slot.closest(".develop-group");
  if (!section) return;
  slot.className = "hsl-tabs";
  slot.setAttribute("role", "tablist");
  let current: HslChannel = "Sat";
  try {
    const saved = localStorage.getItem(TAB_KEY);
    if (saved === "Hue" || saved === "Sat" || saved === "Lum") current = saved;
  } catch {
    /* standard */
  }
  const buttons = HSL_CHANNELS.map((ch) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "hsl-tab";
    b.textContent = ch.label;
    b.setAttribute("role", "tab");
    b.addEventListener("click", () => {
      current = ch.id;
      try {
        localStorage.setItem(TAB_KEY, current);
      } catch {
        /* bare en bekvemmelighet */
      }
      show();
    });
    return { b, id: ch.id };
  });
  const show = (): void => {
    for (const { b, id } of buttons) {
      b.classList.toggle("active", id === current);
      b.setAttribute("aria-selected", String(id === current));
    }
    for (const row of section.querySelectorAll<HTMLElement>(".slider-row")) {
      const id = row.querySelector("input")?.id ?? "";
      if (!id.startsWith("slider-hsl")) continue;
      row.hidden = !id.endsWith(current);
    }
  };
  slot.replaceChildren(...buttons.map((x) => x.b));
  show();
}
