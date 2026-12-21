// Histogram (trinn 22) øverst i redigeringspanelet.
//
// Bildet rendres på nytt i liten størrelse (lengste side 256 px) med NØYAKTIG samme shadere og
// utsnitt som visningen, til en egen framebuffer i samme WebGL-kontekst, og leses tilbake.
// Oppdateres høyst ca. 8 ganger i sekundet. Viser R, G, B og lysstyrke, og andel klippede piksler.
// Trekantene i hjørnene slår klippevarselet i bildet av/på (samme som J).
import "./histogram.css";

import type { RenderInput } from "../gl/pass";
import type { Pipeline } from "../gl/pipeline";

const LONG_SIDE = 256;
const THROTTLE_MS = 120;
const BINS = 256;
/** Andel (0–1) som regnes som merkbar klipping (lyser opp trekanten). */
const CLIP_NOTICE = 0.001;

export interface HistogramStats {
  r: Uint32Array;
  g: Uint32Array;
  b: Uint32Array;
  l: Uint32Array;
  total: number;
  /** Minst én kanal helt hvit. */
  highClipped: number;
  /** Alle kanaler helt svarte. */
  lowClipped: number;
}

/** Teller opp RGBA8-piksler. Eksportert for testing. */
export function computeStats(px: Uint8Array, count: number): HistogramStats {
  const r = new Uint32Array(BINS);
  const g = new Uint32Array(BINS);
  const b = new Uint32Array(BINS);
  const l = new Uint32Array(BINS);
  let high = 0;
  let low = 0;
  for (let i = 0, o = 0; i < count; i++, o += 4) {
    const R = px[o] ?? 0;
    const G = px[o + 1] ?? 0;
    const B = px[o + 2] ?? 0;
    r[R]!++;
    g[G]!++;
    b[B]!++;
    l[Math.min(255, Math.round(0.2126 * R + 0.7152 * G + 0.0722 * B))]!++;
    if (R >= 255 || G >= 255 || B >= 255) high++;
    else if (R <= 0 && G <= 0 && B <= 0) low++;
  }
  return { r, g, b, l, total: count, highClipped: high, lowClipped: low };
}

const pct = (n: number, total: number): string =>
  `${((100 * n) / Math.max(1, total)).toFixed(1).replace(".", ",")} %`;

export class Histogram {
  private readonly canvas: HTMLCanvasElement;
  private readonly lowBtn: HTMLButtonElement;
  private readonly highBtn: HTMLButtonElement;
  private readonly info: HTMLDivElement;
  private fbo: WebGLFramebuffer | null = null;
  private tex: WebGLTexture | null = null;
  private fboW = 0;
  private fboH = 0;
  private fboGl: WebGL2RenderingContext | null = null;
  private pixels = new Uint8Array(0);
  private timer = 0;
  private last = 0;
  private pending: { input: RenderInput; bypass: boolean; key: string } | null = null;

  // UI10A: Sist beregnede bildeinnhold.
  private lastContentKey: string | null = null;

  /** Nullstill når et nytt bilde lastes. */
  invalidate(): void {
    this.lastContentKey = null;
    this.pending = null;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = 0;
    }
    this.clear();
  }

  constructor(
    host: HTMLElement,
    private readonly pipeline: () => Pipeline | null,
    onToggleClip: () => void,
  ) {
    host.className = "histogram";
    const wrap = document.createElement("div");
    wrap.className = "histogram-plot";
    this.canvas = document.createElement("canvas");
    this.canvas.width = BINS;
    this.canvas.height = 96;
    this.canvas.setAttribute("aria-label", "Histogram");
    this.canvas.setAttribute("role", "img");
    this.lowBtn = this.clipButton("low", "Tette skygger – vis i bildet (J)", onToggleClip);
    this.highBtn = this.clipButton("high", "Utbrente høylys – vis i bildet (J)", onToggleClip);
    wrap.append(this.canvas, this.lowBtn, this.highBtn);
    this.info = document.createElement("div");
    this.info.className = "histogram-info";
    this.info.setAttribute("aria-live", "polite");
    host.replaceChildren(wrap, this.info);
    this.clear();
  }

  setClipWarn(on: boolean): void {
    this.lowBtn.classList.toggle("active", on);
    this.highBtn.classList.toggle("active", on);
    this.lowBtn.setAttribute("aria-pressed", String(on));
    this.highBtn.setAttribute("aria-pressed", String(on));
  }

  /** Be om ny beregning (kalles etter hver tegning av bildet). */
  /** UI10A-CONTENT-CACHE: viewport zoom/pan er ikke med i nokkelen. */
  schedule(input: RenderInput, bypass: boolean): void {
    if (!input.geometry) {
      this.invalidate();
      return;
    }
    const key = JSON.stringify([
      input.settings, input.sourceIsRaw, input.grainSeed,
      input.grainCoordScale, input.pixelScale, input.geometry, bypass,
    ]);
    if (key === this.lastContentKey) {
      this.pending = null;
      return;
    }
    this.pending = { input, bypass, key };
    if (this.timer) return;
    const wait = Math.max(0, this.last + THROTTLE_MS - performance.now());
    this.timer = window.setTimeout(() => {
      this.timer = 0;
      const p = this.pending;
      this.pending = null;
      if (!p || p.key === this.lastContentKey) return;
      this.last = performance.now();
      this.compute(p.input, p.bypass);
      this.lastContentKey = p.key;
    }, wait);
  }

  clear(): void {
    const ctx = this.canvas.getContext("2d");
    if (ctx) {
      ctx.fillStyle = "#141414";
      ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    }
    this.info.textContent = "";
    this.lowBtn.classList.remove("clipped");
    this.highBtn.classList.remove("clipped");
  }

  // ---------- Intern ----------

  private clipButton(side: "low" | "high", title: string, onClick: () => void): HTMLButtonElement {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `histogram-clip ${side}`;
    b.title = title;
    b.setAttribute("aria-label", title);
    b.setAttribute("aria-pressed", "false");
    b.addEventListener("click", onClick);
    return b;
  }

  dispose(): void {
    if (this.fboGl && this.fbo) this.fboGl.deleteFramebuffer(this.fbo);
    if (this.fboGl && this.tex) this.fboGl.deleteTexture(this.tex);
    this.fbo = null;
    this.tex = null;
    this.fboGl = null;
    this.fboW = 0;
    this.fboH = 0;
  }

  private ensureTarget(gl: WebGL2RenderingContext, w: number, h: number): boolean {
    const valid = this.fboGl === gl && this.fbo !== null && gl.isFramebuffer(this.fbo);
    if (valid && this.fboW === w && this.fboH === h) return true;
    if (valid) {
      gl.deleteFramebuffer(this.fbo);
      gl.deleteTexture(this.tex);
    }
    const tex = gl.createTexture();
    const fbo = gl.createFramebuffer();
    if (!tex || !fbo) return false;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (!ok) {
      gl.deleteFramebuffer(fbo);
      gl.deleteTexture(tex);
      return false;
    }
    this.fbo = fbo;
    this.tex = tex;
    this.fboW = w;
    this.fboH = h;
    this.fboGl = gl;
    this.pixels = new Uint8Array(w * h * 4);
    return true;
  }

  private compute(input: RenderInput, bypass: boolean): void {
    const pipeline = this.pipeline();
    const geo = input.geometry;
    if (!pipeline || !pipeline.hasImage || !geo) {
      this.clear();
      return;
    }
    const gl = pipeline.gl;
    if (gl.isContextLost()) return;
    const k = Math.min(1, LONG_SIDE / Math.max(geo.outW, geo.outH));
    const w = Math.max(1, Math.round(geo.outW * k));
    const h = Math.max(1, Math.round(geo.outH * k));
    if (!this.ensureTarget(gl, w, h) || !this.fbo) return;

    pipeline.render(
      { scale: w / geo.outW, offsetX: 0, offsetY: 0 },
      { ...input, maskView: -1, splitX: -1, clipWarn: false },
      bypass,
      { framebuffer: this.fbo, width: w, height: h },
    );
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, this.pixels);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.draw(computeStats(this.pixels, w * h));
  }

  private draw(s: HistogramStats): void {
    const ctx = this.canvas.getContext("2d");
    if (!ctx) return;
    const W = this.canvas.width;
    const H = this.canvas.height;
    ctx.globalCompositeOperation = "source-over";
    ctx.fillStyle = "#141414";
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = "#242424";
    ctx.lineWidth = 1;
    for (const x of [64, 128, 192]) {
      ctx.beginPath();
      ctx.moveTo(x + 0.5, 0);
      ctx.lineTo(x + 0.5, H);
      ctx.stroke();
    }

    // Skala: høyeste søyle utenom ytterpunktene (klipping skal ikke flate ut resten).
    let max = 1;
    for (const ch of [s.r, s.g, s.b]) for (let i = 1; i < BINS - 1; i++) max = Math.max(max, ch[i] ?? 0);
    const y = (v: number): number => H - Math.min(1, v / (max * 1.05)) * (H - 2);

    const area = (ch: Uint32Array, color: string): void => {
      ctx.beginPath();
      ctx.moveTo(0, H);
      for (let i = 0; i < BINS; i++) ctx.lineTo((i / (BINS - 1)) * W, y(ch[i] ?? 0));
      ctx.lineTo(W, H);
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
    };
    ctx.globalCompositeOperation = "lighter";
    area(s.r, "rgba(220, 60, 60, 0.75)");
    area(s.g, "rgba(60, 190, 80, 0.75)");
    area(s.b, "rgba(70, 110, 230, 0.75)");
    ctx.globalCompositeOperation = "source-over";
    ctx.beginPath();
    for (let i = 0; i < BINS; i++) {
      const px = (i / (BINS - 1)) * W;
      const py = y(s.l[i] ?? 0);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.strokeStyle = "rgba(235, 235, 235, 0.7)";
    ctx.stroke();

    const low = s.lowClipped / Math.max(1, s.total);
    const high = s.highClipped / Math.max(1, s.total);
    this.lowBtn.classList.toggle("clipped", low >= CLIP_NOTICE);
    this.highBtn.classList.toggle("clipped", high >= CLIP_NOTICE);
    this.info.textContent = `Skygger klippet ${pct(s.lowClipped, s.total)} · høylys klippet ${pct(s.highClipped, s.total)}`;
  }
}
