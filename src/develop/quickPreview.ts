// Plassholder mens den ekte forhåndsvisningen lages:
//   1. miniatyren fra biblioteket (bufret – vises med en gang),
//   2. kameraets innebygde JPEG for RAW-filer (skarp, men UTEN redigeringene dine),
//   3. erstattes av WebGL-bildet når den lineære forhåndsvisningen er klar.
// Plassholderen plasseres som «Tilpass» i redigeringsvisningen, så overgangen blir rolig.
import "./quickPreview.css";

export interface QuickPreview {
  /** LibRaw-flip: 0, 3 (180°), 5 (90° mot klokka), 6 (90° med klokka). */
  flip: number;
  blob: Blob;
}

const HEADER_LEN = 16;
const PADDING = 16; // samme som Viewport i «Tilpass»
const ROTATION: Readonly<Record<number, number>> = { 3: 180, 5: -90, 6: 90 };

/** Tolker «KRQ1»-svaret fra backend. `null` = ingen innebygd forhåndsvisning. */
export function parseQuick(buf: ArrayBuffer): QuickPreview | null {
  if (buf.byteLength <= HEADER_LEN) return null;
  const view = new DataView(buf);
  const magic = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
  if (magic !== "KRQ1") return null;
  const flip = view.getUint32(4, true);
  return { flip, blob: new Blob([buf.slice(HEADER_LEN)], { type: "image/jpeg" }) };
}

export class Placeholder {
  private current: HTMLImageElement | null = null;
  private currentSize = 0;
  private generation = 0;
  private readonly urls = new Set<string>();
  private readonly label: HTMLDivElement;

  constructor(
    private readonly stage: HTMLElement,
    private readonly anchor: Element,
  ) {
    this.label = document.createElement("div");
    this.label.className = "placeholder-label";
    this.label.textContent = "Forhåndsvisning – gjør klar for redigering …";
    this.label.hidden = true;
    anchor.after(this.label);
    new ResizeObserver(() => this.layout()).observe(stage);
  }

  /** Viser et bilde hvis det er skarpere (større) enn det som vises nå. */
  show(src: string, flip: number, ownsUrl: boolean): void {
    if (ownsUrl) this.urls.add(src);
    const generation = this.generation;
    const img = document.createElement("img");
    img.className = "placeholder-img";
    img.alt = "";
    img.decoding = "async";
    img.draggable = false;
    img.style.visibility = "hidden";
    img.dataset.rotation = String(ROTATION[flip] ?? 0);
    img.addEventListener(
      "load",
      () => {
        const size = Math.max(img.naturalWidth, img.naturalHeight);
        if (generation !== this.generation || size <= this.currentSize) {
          img.remove();
          return;
        }
        this.current?.remove();
        this.current = img;
        this.currentSize = size;
        this.layout();
        img.style.visibility = "visible";
        this.stage.classList.add("has-placeholder");
        this.label.hidden = false;
      },
      { once: true },
    );
    img.addEventListener("error", () => img.remove(), { once: true });
    this.anchor.after(img); // over lerretet, under etiketten og lasteindikatoren
    img.src = src;
  }

  /** Nullstill størrelsesterskel ved bytte til nytt bilde, men behold gammelt bilde synlig til det nye er ferdig dekodet. */
  resetForNewPhoto(): void {
    this.generation++;
    this.currentSize = 0;
  }

  clear(): void {
    this.generation++;
    for (const img of this.stage.querySelectorAll(".placeholder-img")) img.remove();
    this.current = null;
    this.currentSize = 0;
    for (const url of this.urls) URL.revokeObjectURL(url);
    this.urls.clear();
    this.label.hidden = true;
    this.stage.classList.remove("has-placeholder");
  }

  private layout(): void {
    const img = this.current;
    if (!img) return;
    const w = this.stage.clientWidth;
    const h = this.stage.clientHeight;
    const nw = img.naturalWidth;
    const nh = img.naturalHeight;
    if (w === 0 || h === 0 || nw === 0 || nh === 0) return;
    const rotation = Number(img.dataset.rotation ?? 0);
    const sideways = Math.abs(rotation) === 90;
    const dw = sideways ? nh : nw;
    const dh = sideways ? nw : nh;
    const scale = Math.max(0.01, Math.min((w - 2 * PADDING) / dw, (h - 2 * PADDING) / dh));
    img.style.width = `${nw * scale}px`;
    img.style.height = `${nh * scale}px`;
    img.style.transform = `translate(-50%, -50%) rotate(${rotation}deg)`;
  }
}
