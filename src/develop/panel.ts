// Høyre panel i redigeringsvisningen: glidere bygget fra SLIDER_GROUPS.
import { DEFAULT_SETTINGS, SLIDER_GROUPS, clampSetting, type DevelopSettings, type SliderDef } from "./settings";

interface SliderParts {
  def: SliderDef;
  row: HTMLDivElement;
  input: HTMLInputElement;
  output: HTMLOutputElement;
}

export class DevelopPanel {
  private readonly sliders = new Map<keyof DevelopSettings, SliderParts>();
  private readonly saveState: HTMLSpanElement;

  constructor(
    container: HTMLElement,
    private readonly onChange: (key: keyof DevelopSettings, value: number) => void,
    onReset: () => void,
  ) {
    const frag = document.createDocumentFragment();
    for (const group of SLIDER_GROUPS) {
      const section = document.createElement("section");
      section.className = "develop-group";
      const h3 = document.createElement("h3");
      h3.textContent = group.title;
      section.append(h3);
      for (const def of group.sliders) section.append(this.createSlider(def));
      frag.append(section);
    }

    const actions = document.createElement("div");
    actions.className = "develop-actions";
    const reset = document.createElement("button");
    reset.type = "button";
    reset.className = "small";
    reset.textContent = "Tilbakestill alt";
    reset.addEventListener("click", onReset);
    this.saveState = document.createElement("span");
    this.saveState.className = "save-state";
    this.saveState.setAttribute("aria-live", "polite");
    actions.append(reset, this.saveState);

    const help = document.createElement("div");
    help.className = "shortcut-help";
    help.innerHTML =
      "<b>Snarveier</b><br>" +
      "Esc – tilbake til biblioteket<br>" +
      "\\ – før/etter<br>" +
      "G – korntest på grå gradient<br>" +
      "← / → – forrige / neste bilde<br>" +
      "Z eller klikk – tilpass / 100 %<br>" +
      "+ / − – zoom, 0 – tilpass<br>" +
      "Dobbeltklikk på glider – nullstill";

    frag.append(actions, help);
    container.replaceChildren(frag);
  }

  setValues(settings: DevelopSettings): void {
    for (const [key, parts] of this.sliders) this.show(parts, settings[key]);
  }

  /** Viser lagringsstatus ved siden av «Tilbakestill alt». */
  setSaveState(text: string, isError = false): void {
    this.saveState.textContent = text;
    this.saveState.classList.toggle("error", isError);
  }

  /** Slår av gliderne (f.eks. mens bildet lastes eller hvis redigeringene ikke kunne leses). */
  setEnabled(enabled: boolean): void {
    for (const parts of this.sliders.values()) parts.input.disabled = !enabled;
  }

  private createSlider(def: SliderDef): HTMLDivElement {
    const id = `slider-${def.key}`;
    const row = document.createElement("div");
    row.className = "slider-row";

    const label = document.createElement("label");
    label.htmlFor = id;
    label.textContent = def.label;

    const output = document.createElement("output");
    output.htmlFor.add(id);

    const input = document.createElement("input");
    input.type = "range";
    input.id = id;
    input.min = String(def.min);
    input.max = String(def.max);
    input.step = String(def.step);
    input.title = "Dobbeltklikk for å nullstille";
    if (def.track) {
      input.classList.add("tinted");
      input.style.setProperty("--track", def.track);
    }

    const parts: SliderParts = { def, row, input, output };
    input.addEventListener("input", () => {
      const value = this.parse(def, input.value);
      this.show(parts, value);
      this.onChange(def.key, value);
    });
    const reset = (): void => {
      const value = DEFAULT_SETTINGS[def.key];
      this.show(parts, value);
      this.onChange(def.key, value);
    };
    input.addEventListener("dblclick", reset);
    label.addEventListener("dblclick", reset);

    row.append(label, output, input);
    this.sliders.set(def.key, parts);
    this.show(parts, DEFAULT_SETTINGS[def.key]);
    return row;
  }

  private parse(def: SliderDef, raw: string): number {
    return clampSetting(def.key, Number(raw));
  }

  private show(parts: SliderParts, value: number): void {
    parts.input.value = String(value);
    parts.output.textContent = parts.def.format(value);
    parts.row.classList.toggle("changed", value !== DEFAULT_SETTINGS[parts.def.key]);
  }
}
