// Full-screen Slideshow module with smooth crossfade, shuffle, loop, interval, and auto-hiding controls.
import { thumbUrl, type FileEntry } from "../api";
import { t } from "../i18n";
import { toggleFullscreen } from "../ui/fullscreen";
import { exportSlideshowVideo } from "./slideshowVideo";
import "./slideshow.css";

export interface SlideshowHost {
  files(): FileEntry[];
  selected(): FileEntry[];
  status(message: string, error?: boolean): void;
}

const INTERVALS = [2, 3, 5, 8, 12] as const;

function shuffleCopy<T>(items: readonly T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j]!, arr[i]!];
  }
  return arr;
}

export class Slideshow {
  private readonly dialog = document.createElement("dialog");
  private readonly imgA = document.createElement("img");
  private readonly imgB = document.createElement("img");
  private readonly infoEl = document.createElement("div");
  private readonly infoTitle = document.createElement("span");
  private readonly infoSub = document.createElement("span");
  private readonly counterEl = document.createElement("div");
  private readonly bar = document.createElement("div");
  private readonly playBtn: HTMLButtonElement;
  private readonly shuffleBtn: HTMLButtonElement;
  private videoAbort: AbortController | null = null;
  private readonly loopBtn: HTMLButtonElement;
  private readonly infoBtn: HTMLButtonElement;
  private readonly intervalSel = document.createElement("select");
  private readonly progress = document.createElement("div");

  private baseFiles: FileEntry[] = [];
  private deck: FileEntry[] = [];
  private index = 0;
  private showA = true;
  private playing = true;
  private shuffle = false;
  private loop = true;
  private showInfo = true;
  private intervalSec = 5;
  private timer = 0;
  private idleTimer = 0;
  private openState = false;
  private preload = new Image();

  constructor(private readonly host: SlideshowHost) {
    this.dialog.className = "kr-slideshow";
    this.dialog.setAttribute("aria-label", t("slide.title"));

    const stage = document.createElement("div");
    stage.className = "kr-ss-stage";
    this.imgA.className = "kr-ss-img";
    this.imgB.className = "kr-ss-img";
    this.imgA.alt = "";
    this.imgB.alt = "";
    stage.append(this.imgA, this.imgB);

    this.infoEl.className = "kr-ss-info";
    this.infoSub.className = "kr-ss-info-sub";
    this.infoEl.append(this.infoTitle, this.infoSub);
    this.counterEl.className = "kr-ss-counter";

    this.bar.className = "kr-ss-bar";
    const mkBtn = (label: string, title: string, onClick: () => void): HTMLButtonElement => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = label;
      b.title = title;
      b.addEventListener("click", (ev) => { ev.stopPropagation(); onClick(); });
      return b;
    };

    const prevBtn = mkBtn("‹", t("slide.prev"), () => this.step(-1));
    this.playBtn = mkBtn(t("slide.pause"), t("slide.playTip"), () => this.togglePlay());
    const nextBtn = mkBtn("›", t("slide.next"), () => this.step(1));

    this.intervalSel.setAttribute("aria-label", t("slide.interval"));
    for (const sec of INTERVALS) {
      this.intervalSel.append(new Option(`${sec} s`, String(sec)));
    }
    this.intervalSel.value = String(this.intervalSec);
    this.intervalSel.addEventListener("change", () => {
      this.intervalSec = Number(this.intervalSel.value) || 5;
      this.restartTimer();
    });

    this.shuffleBtn = mkBtn("⇄", t("slide.shuffle"), () => this.toggleShuffle());
    this.shuffleBtn.setAttribute("aria-pressed", "false");
    this.loopBtn = mkBtn("↻", t("slide.loop"), () => this.toggleLoop());
    this.loopBtn.setAttribute("aria-pressed", "true");
    this.infoBtn = mkBtn("i", t("slide.info"), () => this.toggleInfo());
    this.infoBtn.setAttribute("aria-pressed", "true");
    const fsBtn = mkBtn("⛶", t("fs.toggleTip"), () => { void toggleFullscreen(); });
    const exportBtn = mkBtn(t("slide.vidBtn"), t("slide.vidTip"), () => { void this.exportVideo(); });
    const closeBtn = mkBtn(t("slide.close"), t("slide.closeTip"), () => this.close());

    this.bar.append(prevBtn, this.playBtn, nextBtn, this.intervalSel, this.shuffleBtn, this.loopBtn, this.infoBtn, fsBtn, exportBtn, closeBtn);
    this.progress.className = "kr-ss-progress";

    this.dialog.append(stage, this.infoEl, this.counterEl, this.bar, this.progress);
    document.body.append(this.dialog);

    this.dialog.addEventListener("mousemove", () => this.wakeUi());
    this.dialog.addEventListener("click", (ev) => {
      if (ev.target === this.dialog || ev.target === stage) this.wakeUi();
    });
    this.dialog.addEventListener("close", () => this.cleanup());
    this.dialog.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") { ev.preventDefault(); this.close(); return; }
      if (ev.key === "F11") { ev.preventDefault(); void toggleFullscreen(); return; }
      if (ev.target instanceof HTMLSelectElement) return;
      if (ev.key === "ArrowRight") { ev.preventDefault(); this.step(1); }
      else if (ev.key === "ArrowLeft") { ev.preventDefault(); this.step(-1); }
      else if (ev.key === " ") { ev.preventDefault(); this.togglePlay(); }
      else if (ev.key.toLowerCase() === "i") { ev.preventDefault(); this.toggleInfo(); }
      else if (ev.key.toLowerCase() === "s") { ev.preventDefault(); this.toggleShuffle(); }
    });
  }

  get active(): boolean {
    return this.openState;
  }

  open(): void {
    if (this.dialog.open) return;
    const sel = this.host.selected();
    this.baseFiles = sel.length >= 2 ? [...sel] : [...this.host.files()];
    if (!this.baseFiles.length) {
      this.host.status(t("slide.empty"), true);
      return;
    }
    this.deck = this.shuffle ? shuffleCopy(this.baseFiles) : [...this.baseFiles];
    this.index = sel.length === 1 ? Math.max(0, this.deck.findIndex((f) => f.id === sel[0]!.id)) : 0;
    this.playing = true;
    this.playBtn.textContent = t("slide.pause");
    this.infoEl.hidden = !this.showInfo;
    this.imgA.classList.remove("is-visible");
    this.imgB.classList.remove("is-visible");
    this.openState = true;
    this.dialog.showModal();
    this.renderSlide();
    this.restartTimer();
    this.wakeUi();
  }

  close(): void {
    if (this.dialog.open) this.dialog.close();
  }

  private cleanup(): void {
    this.videoAbort?.abort();
    this.videoAbort = null;
    this.openState = false;
    window.clearInterval(this.timer);
    window.clearTimeout(this.idleTimer);
    this.timer = 0;
    this.idleTimer = 0;
    this.baseFiles = [];
    this.deck = [];
    this.dialog.classList.remove("is-idle");
  }

  private wakeUi(): void {
    this.dialog.classList.remove("is-idle");
    window.clearTimeout(this.idleTimer);
    if (this.playing) {
      this.idleTimer = window.setTimeout(() => {
        if (this.playing && this.openState) this.dialog.classList.add("is-idle");
      }, 2500);
    }
  }

  private restartTimer(): void {
    window.clearInterval(this.timer);
    this.timer = 0;
    if (!this.playing || !this.openState || this.deck.length <= 1) return;
    this.timer = window.setInterval(() => this.step(1), this.intervalSec * 1000);
  }

  private togglePlay(): void {
    this.playing = !this.playing;
    this.playBtn.textContent = this.playing ? t("slide.pause") : t("slide.play");
    this.restartTimer();
    this.wakeUi();
  }

  private toggleShuffle(): void {
    this.shuffle = !this.shuffle;
    this.shuffleBtn.setAttribute("aria-pressed", String(this.shuffle));
    const current = this.deck[this.index];
    this.deck = this.shuffle ? shuffleCopy(this.baseFiles) : [...this.baseFiles];
    if (current) {
      const idx = this.deck.findIndex((f) => f.id === current.id);
      this.index = idx >= 0 ? idx : 0;
    }
    this.counterEl.textContent = `${this.index + 1} / ${this.deck.length}`;
  }

  private toggleLoop(): void {
    this.loop = !this.loop;
    this.loopBtn.setAttribute("aria-pressed", String(this.loop));
  }

  private toggleInfo(): void {
    this.showInfo = !this.showInfo;
    this.infoBtn.setAttribute("aria-pressed", String(this.showInfo));
    this.infoEl.hidden = !this.showInfo;
  }

  private step(delta: number): void {
    if (!this.deck.length) return;
    let next = this.index + delta;
    if (next >= this.deck.length) {
      if (!this.loop) {
        this.playing = false;
        this.playBtn.textContent = t("slide.play");
        this.restartTimer();
        this.wakeUi();
        return;
      }
      next = 0;
    } else if (next < 0) {
      next = this.loop ? this.deck.length - 1 : 0;
    }
    this.index = next;
    this.renderSlide();
    this.restartTimer();
  }

  private async exportVideo(): Promise<void> {
    if (!this.deck.length) return;
    const wasPlaying = this.playing;
    this.playing = false;
    this.restartTimer();
    this.playBtn.textContent = t("slide.play");
    const abort = new AbortController();
    this.videoAbort = abort;
    const banner = document.createElement("div");
    banner.className = "kr-ss-info";
    banner.style.cssText = "top:50%;left:50%;transform:translate(-50%,-50%);padding:16px 22px;font-size:14px;align-items:center;gap:10px;pointer-events:auto;z-index:20;background:rgba(15,15,18,0.92);border:1px solid rgba(255,255,255,0.2);";
    const msg = document.createElement("span");
    msg.textContent = t("slide.vidStarting");
    const vidProg = document.createElement("progress");
    vidProg.max = this.deck.length;
    vidProg.value = 0;
    vidProg.style.width = "160px";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.textContent = t("action.cancel");
    cancel.addEventListener("click", () => abort.abort());
    banner.append(msg, vidProg, cancel);
    this.dialog.append(banner);
    try {
      const { blob, ext } = await exportSlideshowVideo({
        files: this.deck,
        intervalSec: this.intervalSec,
        width: 1280,
        height: 720,
        kenBurns: true,
        showCaption: this.showInfo,
        signal: abort.signal,
        onProgress: (i, n) => { msg.textContent = t("slide.vidProgress", { i, n }); vidProg.max = n; vidProg.value = i; },
      });
      if (!abort.signal.aborted && blob.size > 0) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `skimre-slideshow.${ext}`;
        a.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
        this.host.status(t("slide.vidDone", { ext }));
      }
    } catch (err) {
      this.host.status(t("slide.vidFail", { err: String(err) }), true);
    } finally {
      banner.remove();
      if (wasPlaying && this.openState) {
        this.playing = true;
        this.playBtn.textContent = t("slide.pause");
        this.restartTimer();
      }
    }
  }

  private renderSlide(): void {
    const file = this.deck[this.index];
    if (!file) return;
    const incoming = this.showA ? this.imgA : this.imgB;
    const outgoing = this.showA ? this.imgB : this.imgA;
    this.showA = !this.showA;

    const url = thumbUrl(file);
    incoming.onload = () => {
      incoming.classList.add("is-visible");
      outgoing.classList.remove("is-visible");
    };
    incoming.src = url;
    if (incoming.complete) {
      incoming.classList.add("is-visible");
      outgoing.classList.remove("is-visible");
    }

    this.infoTitle.textContent = file.fileName;
    const stars = file.rating > 0 ? "★".repeat(file.rating) : "";
    const parts = [stars, file.folder || ""].filter(Boolean);
    this.infoSub.textContent = parts.join(" · ");
    this.counterEl.textContent = `${this.index + 1} / ${this.deck.length}`;
    this.progress.style.width = `${((this.index + 1) / this.deck.length) * 100}%`;

    // Preload next photo for instant crossfade
    const nextFile = this.deck[(this.index + 1) % this.deck.length];
    if (nextFile && nextFile.id !== file.id) {
      this.preload.src = thumbUrl(nextFile);
    }
  }
}
