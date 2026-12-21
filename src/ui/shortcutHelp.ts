// UI5-SHORTCUTS: felles oversikt over tastatursnarveier (F1).
import "./shortcutHelp.css";

type Section = { title: string; rows: Array<[string, string]> };

const SECTIONS: Section[] = [
  {
    title: "Bibliotek",
    rows: [
      ["Piltaster", "Flytt mellom bilder"],
      ["Shift + piltast", "Utvid utvalget"],
      ["Home / End", "Første / siste bilde"],
      ["PageUp / PageDown", "En side opp / ned"],
      ["Ctrl + A", "Velg alle"],
      ["Esc", "Tilbake til ett bilde"],
      ["Enter", "Åpne i redigering"],
      ["Ctrl + klikk / Shift + klikk", "Legg til / velg område"],
      ["Ctrl + Shift + C / V", "Kopier / lim inn innstillinger"],
      ["Ctrl + Shift + Z", "Angre siste innliming"],
    ],
  },
  {
    title: "Merking (bibliotek og redigering)",
    rows: [
      ["1–5", "Stjerner (samme tall igjen fjerner)"],
      ["0", "Fjern stjerner (bare i biblioteket)"],
      ["P / X / U", "Valgt / forkastet / fjern flagg"],
      ["6 / 7 / 8 / 9", "Rød / gul / grønn / blå etikett"],
    ],
  },
  {
    title: "Redigering",
    rows: [
      ["← / →", "Forrige / neste bilde"],
      ["Ctrl + Alt + J / L", "Roter 90° mot / med klokka"],
      ["Ctrl + Shift + H", "Speilvend vannrett"],
      ["R", "Beskjæring av/på"],
      ["\\", "Vis før"],
      ["Y", "Delt før/etter"],
      ["J", "Klippevarsel"],
      ["B / [ / ]", "Pensel / mindre / større pensel"],
      ["O / M", "Maskeoverlegg / vis maske"],
      ["G", "Korntest"],
      ["Z / 0 / + / −", "Veksle zoom / tilpass / zoom inn / ut"],
      ["Ctrl + Z / Ctrl + Shift + Z", "Angre / gjør om"],
      ["Ctrl + E", "Eksporter"],
      ["Esc", "Avslutt verktøy / lukk"],
    ],
  },
  {
    title: "Negativlab",
    rows: [
      ["\\", "Veksle negativ / positiv"],
      ["Ctrl + Z / Ctrl + Shift + Z", "Angre / gjør om"],
      ["[ / ]", "Mindre / større støvfjerningspensel"],
      ["Ctrl + Alt + J / L", "Roter 90° venstre / høyre"],
      ["Ctrl + Shift + H / V", "Speil vannrett / loddrett"],
      ["Enter / Esc", "Bekreft / avbryt beskjæring"],
    ],
  },
];

let dialog: HTMLDialogElement | null = null;

function build(): HTMLDialogElement {
  const d = document.createElement("dialog");
  d.className = "kr-shortcut-help";
  d.setAttribute("aria-labelledby", "kr-shortcut-help-title");
  const head = document.createElement("div");
  head.className = "kr-shortcut-head";
  const h = document.createElement("h2");
  h.id = "kr-shortcut-help-title";
  h.textContent = "Tastatursnarveier";
  const close = document.createElement("button");
  close.type = "button";
  close.textContent = "Lukk";
  close.addEventListener("click", () => d.close());
  head.append(h, close);
  const body = document.createElement("div");
  body.className = "kr-shortcut-body";
  for (const s of SECTIONS) {
    const sec = document.createElement("section");
    const t = document.createElement("h3");
    t.textContent = s.title;
    const dl = document.createElement("dl");
    for (const [k, v] of s.rows) {
      const dt = document.createElement("dt");
      const kbd = document.createElement("kbd");
      kbd.textContent = k;
      dt.append(kbd);
      const dd = document.createElement("dd");
      dd.textContent = v;
      dl.append(dt, dd);
    }
    sec.append(t, dl);
    body.append(sec);
  }
  const foot = document.createElement("p");
  foot.className = "kr-shortcut-foot";
  foot.textContent = "Trykk F1 for å vise eller skjule denne oversikten.";
  d.append(head, body, foot);
  d.addEventListener("click", (e) => { if (e.target === d) d.close(); });
  document.body.append(d);
  return d;
}

export function openShortcutHelp(): void {
  dialog ??= build();
  if (!dialog.open) dialog.showModal();
}

document.addEventListener("keydown", (ev) => {
  if (ev.key !== "F1" || ev.repeat || ev.ctrlKey || ev.metaKey || ev.altKey) return;
  const other = document.querySelector("dialog[open]");
  if (other && other !== dialog) return;
  ev.preventDefault();
  if (dialog?.open) dialog.close();
  else openShortcutHelp();
});