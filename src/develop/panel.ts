// Høyre panel i redigeringsvisningen: glidere bygget fra SLIDER_GROUPS.
import { DEFAULT_SETTINGS, SLIDER_GROUPS, type DevelopSettings, type SliderDef } from "./settings";

interface SliderParts {
  def: SliderDef;
  row: HTMLDivElement;
  input: HTMLInputElement;
  output: HTMLOutputElement;
}

export class DevelopPanel {
  private readonly sliders = new Map<keyof DevelopSettings, SliderParts>();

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
    actions.append(reset);

    const help = document.createElement("div");
    help.className = "shortcut-help";
    help.innerHTML =
      "<b>Snarveier</b><br>" +
      "Esc – tilbake til biblioteket<br>" +
      "\\ – før/etter<br>" +
      "Z eller klikk – tilpass / 100 %<br>" +
      "+ / − – zoom, 0 – tilpass<br>" +
      "Dobbeltklikk på glider – nullstill";

    frag.append(actions, help);
    container.replaceChildren(frag);
  }

  setValues(settings: DevelopSettings): void {
    for (const [key, parts] of this.sliders) this.show(parts, settings[key]);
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
    const value = Number(raw);
    if (!Number.isFinite(value)) return DEFAULT_SETTINGS[def.key];
    return Math.min(def.max, Math.max(def.min, value));
  }

  private show(parts: SliderParts, value: number): void {
    parts.input.value = String(value);
    parts.output.textContent = parts.def.format(value);
    parts.row.classList.toggle("changed", value !== DEFAULT_SETTINGS[parts.def.key]);
  }
}
