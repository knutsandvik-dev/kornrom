// HSL-fargemikser (trinn 18): fargetone, metning og lysstyrke for åtte fargeområder.
// Innstillingene er vanlige tall-felt (hslRedHue, hslRedSat, …), så lagring, angre, kopier/lim inn,
// eksport og miniatyrer virker automatisk. Panelet viser én av tre faner om gangen.
import type { SliderDef } from "./sliderDef";
import { t } from "../i18n";

export const HSL_COLORS = [
  { id: "Red", name: t("hsl.color.Red"), hue: 0, css: "#e0504a" },
  { id: "Orange", name: t("hsl.color.Orange"), hue: 30, css: "#e8913c" },
  { id: "Yellow", name: t("hsl.color.Yellow"), hue: 60, css: "#e3cf45" },
  { id: "Green", name: t("hsl.color.Green"), hue: 120, css: "#58b85a" },
  { id: "Aqua", name: t("hsl.color.Aqua"), hue: 180, css: "#4cc3c3" },
  { id: "Blue", name: t("hsl.color.Blue"), hue: 240, css: "#4f72dd" },
  { id: "Purple", name: t("hsl.color.Purple"), hue: 280, css: "#9a5cd6" },
  { id: "Magenta", name: t("hsl.color.Magenta"), hue: 320, css: "#d655b4" },
] as const;

export type HslColorId = (typeof HSL_COLORS)[number]["id"];
export type HslChannel = "Hue" | "Sat" | "Lum";
export type HslKey = `hsl${HslColorId}${HslChannel}`;
export type HslSettings = Record<HslKey, number>;

export const HSL_CHANNELS: readonly { id: HslChannel; label: string }[] = [
  { id: "Hue", label: t("hsl.hue") },
  { id: "Sat", label: t("hsl.sat") },
  { id: "Lum", label: t("hsl.lum") },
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
export const HSL_SLIDERS: SliderDef<HslKey>[] = HSL_CHANNELS.flatMap((ch) =>
  HSL_COLORS.map(
    (c): SliderDef<HslKey> => ({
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
const COLOR_KEY = "kornrom.hslColor.v1";
const MODE_KEY = "kornrom.hslView.v1";

export interface HslTabsHandle {
  selectColor(id: HslColorId): void;
  setPickActive(active: boolean): void;
}

/** Kompakt fargeprikk-velger over HSL-gliderne (3 glidere for én farge, eller klassisk Alle-visning). */
export function mountHslTabs(slot: HTMLElement, onPickToggle?: () => void): HslTabsHandle | null {
  const section = slot.closest(".develop-group");
  if (!section) return null;
  section.classList.add("hsl-compact-group");
  slot.className = "hsl-controls";

  let viewMode: "single" | "all" = "single";
  let currentColor: HslColorId = "Orange";
  let currentChannel: HslChannel = "Sat";
  try {
    const m = localStorage.getItem(MODE_KEY);
    if (m === "single" || m === "all") viewMode = m;
    const c = localStorage.getItem(COLOR_KEY) as HslColorId | null;
    if (c && HSL_COLORS.some((x) => x.id === c)) currentColor = c;
    const ch = localStorage.getItem(TAB_KEY);
    if (ch === "Hue" || ch === "Sat" || ch === "Lum") currentChannel = ch;
  } catch { /* standard */ }

  const dotBar = document.createElement("div");
  dotBar.className = "hsl-dot-bar";
  dotBar.setAttribute("role", "radiogroup");
  dotBar.setAttribute("aria-label", t("hsl.pickRange"));

  const dots = HSL_COLORS.map((c) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "hsl-dot";
    b.title = c.name;
    b.setAttribute("aria-label", c.name);
    b.style.setProperty("--dot-color", c.css);
    b.addEventListener("click", () => {
      currentColor = c.id;
      viewMode = "single";
      try {
        localStorage.setItem(COLOR_KEY, currentColor);
        localStorage.setItem(MODE_KEY, viewMode);
      } catch { /* optional */ }
      show();
    });
    dotBar.append(b);
    return { b, def: c };
  });

  const pickBtn = document.createElement("button");
  pickBtn.type = "button";
  pickBtn.className = "hsl-pick-btn";
  pickBtn.textContent = "⌖";
  pickBtn.title = t("hsl.pickTip");
  pickBtn.setAttribute("aria-label", t("hsl.pickBtn"));
  pickBtn.setAttribute("aria-pressed", "false");
  if (onPickToggle) {
    pickBtn.addEventListener("click", () => onPickToggle());
    dotBar.append(pickBtn);
  }

  const allBtn = document.createElement("button");
  allBtn.type = "button";
  allBtn.className = "hsl-mode-all";
  allBtn.textContent = t("hsl.all");
  allBtn.title = t("hsl.allTip");
  allBtn.addEventListener("click", () => {
    viewMode = viewMode === "single" ? "all" : "single";
    try { localStorage.setItem(MODE_KEY, viewMode); } catch { /* optional */ }
    show();
  });
  dotBar.append(allBtn);

  const colorName = document.createElement("div");
  colorName.className = "hsl-color-name";

  const tabBar = document.createElement("div");
  tabBar.className = "hsl-tabs";
  tabBar.setAttribute("role", "tablist");
  const tabButtons = HSL_CHANNELS.map((ch) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "hsl-tab";
    b.textContent = ch.label;
    b.setAttribute("role", "tab");
    b.addEventListener("click", () => {
      currentChannel = ch.id;
      try { localStorage.setItem(TAB_KEY, currentChannel); } catch { /* optional */ }
      show();
    });
    tabBar.append(b);
    return { b, id: ch.id };
  });

  const rows = [...section.querySelectorAll<HTMLElement>(".slider-row")]
    .map((row) => ({
      row,
      input: row.querySelector<HTMLInputElement>('input[type="range"]'),
      label: row.querySelector<HTMLLabelElement>("label"),
    }))
    .filter((r): r is { row: HTMLElement; input: HTMLInputElement; label: HTMLLabelElement | null } => Boolean(r.input?.id.startsWith("slider-hsl")));

  // Husk opprinnelig fargenavn på hver label så vi kan bytte til «Fargetone/Metning/Lysstyrke» i én-farge-modus.
  const origLabels = new Map<HTMLElement, string>();
  for (const r of rows) {
    if (r.label) origLabels.set(r.label, r.label.textContent ?? "");
  }

  const updateChangedDots = (): void => {
    for (const { b, def } of dots) {
      const changed = rows.some((r) => r.input.id.startsWith(`slider-hsl${def.id}`) && Math.abs(Number(r.input.value)) > 0.01);
      b.classList.toggle("changed", changed);
    }
  };

  const show = (): void => {
    const isSingle = viewMode === "single";
    allBtn.setAttribute("aria-pressed", String(!isSingle));
    tabBar.hidden = isSingle;
    colorName.hidden = !isSingle;
    const def = HSL_COLORS.find((c) => c.id === currentColor);
    colorName.textContent = def ? def.name : currentColor;
    for (const { b, def: c } of dots) {
      const active = isSingle && c.id === currentColor;
      b.classList.toggle("active", active);
      b.setAttribute("aria-checked", String(active));
    }
    for (const { b, id } of tabButtons) {
      b.classList.toggle("active", id === currentChannel);
      b.setAttribute("aria-selected", String(id === currentChannel));
    }
    for (const r of rows) {
      const id = r.input.id;
      if (isSingle) {
        const matchColor = id.startsWith(`slider-hsl${currentColor}`);
        r.row.hidden = !matchColor;
        if (matchColor && r.label) {
          r.label.textContent = id.endsWith("Hue") ? t("hsl.hue") : id.endsWith("Sat") ? t("hsl.sat") : t("hsl.lum");
        }
      } else {
        r.row.hidden = !id.endsWith(currentChannel);
        if (r.label) r.label.textContent = origLabels.get(r.label) ?? r.label.textContent;
      }
    }
    updateChangedDots();
  };

  section.addEventListener("input", () => updateChangedDots());
  slot.replaceChildren(dotBar, colorName, tabBar);
  show();
  return {
    selectColor(id: HslColorId): void {
      currentColor = id;
      viewMode = "single";
      try {
        localStorage.setItem(COLOR_KEY, currentColor);
        localStorage.setItem(MODE_KEY, viewMode);
      } catch { /* optional */ }
      show();
    },
    setPickActive(active: boolean): void {
      pickBtn.setAttribute("aria-pressed", String(active));
      pickBtn.classList.toggle("active", active);
    },
  };
}
