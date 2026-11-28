// Zoom og panorering. Alle mål er i ENHETSPIKSLER (canvas.width/height), ikke CSS-piksler.
// scale = enhetspiksler per bildepiksel i forhåndsvisningen. 1 = «100 %».

const MIN_SCALE = 0.02;
const MAX_SCALE = 16;

export class Viewport {
  scale = 1;
  offsetX = 0;
  offsetY = 0;
  fit = true;
  private imageW = 0;
  private imageH = 0;
  private canvasW = 0;
  private canvasH = 0;
  private padding = 16;

  setImage(width: number, height: number): void {
    this.imageW = width;
    this.imageH = height;
    this.fit = true;
    this.applyFit();
  }

  resize(canvasW: number, canvasH: number, padding: number): void {
    this.canvasW = canvasW;
    this.canvasH = canvasH;
    this.padding = padding;
    if (this.fit) this.applyFit();
    else this.clamp();
  }

  get hasImage(): boolean {
    return this.imageW > 0 && this.imageH > 0;
  }

  /** Kan bildet panoreres (større enn lerretet)? */
  get canPan(): boolean {
    return this.imageW * this.scale > this.canvasW || this.imageH * this.scale > this.canvasH;
  }

  fitScale(): number {
    if (!this.hasImage || this.canvasW <= 0 || this.canvasH <= 0) return 1;
    const availW = Math.max(1, this.canvasW - 2 * this.padding);
    const availH = Math.max(1, this.canvasH - 2 * this.padding);
    return Math.min(availW / this.imageW, availH / this.imageH);
  }

  applyFit(): void {
    this.fit = true;
    this.scale = this.fitScale();
    this.clamp();
  }

  /** Zoomer slik at bildepunktet under (ax, ay) blir liggende i ro. */
  zoomTo(newScale: number, ax: number, ay: number): void {
    if (!this.hasImage) return;
    const s = Math.min(MAX_SCALE, Math.max(MIN_SCALE, newScale));
    const ix = (ax - this.offsetX) / this.scale;
    const iy = (ay - this.offsetY) / this.scale;
    this.scale = s;
    this.offsetX = ax - ix * s;
    this.offsetY = ay - iy * s;
    this.fit = false;
    this.clamp();
  }

  zoomStep(direction: 1 | -1): void {
    this.zoomTo(this.scale * (direction > 0 ? 1.25 : 0.8), this.canvasW / 2, this.canvasH / 2);
  }

  /** Klikk/Z: tilpass ↔ 100 % rundt et punkt. */
  toggleFit(ax: number, ay: number): void {
    if (this.fit) this.zoomTo(1, ax, ay);
    else this.applyFit();
  }

  zoom100(): void {
    this.zoomTo(1, this.canvasW / 2, this.canvasH / 2);
  }

  panBy(dx: number, dy: number): void {
    this.offsetX += dx;
    this.offsetY += dy;
    this.clamp();
  }

  label(): string {
    if (!this.hasImage) return "";
    const pct = Math.round(this.scale * 100);
    return this.fit ? `Tilpass · ${pct} %` : `${pct} %`;
  }

  /** Sentrerer bildet når det er mindre enn lerretet, ellers hindres tomrom ved kantene. */
  private clamp(): void {
    const w = this.imageW * this.scale;
    const h = this.imageH * this.scale;
    this.offsetX = w <= this.canvasW ? (this.canvasW - w) / 2 : Math.min(0, Math.max(this.canvasW - w, this.offsetX));
    this.offsetY = h <= this.canvasH ? (this.canvasH - h) / 2 : Math.min(0, Math.max(this.canvasH - h, this.offsetY));
  }
}
