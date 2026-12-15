// Angre / gjør om (trinn 15).
//
// Hver endring meldes med `touched()`. Endringer som kommer tett (dra i en glider, flytte
// beskjæringsrammen) slås sammen til ETT steg: et steg lagres først når det har vært stille
// i `quietMs`. Angre/gjør om lagrer ventende endringer først, så ingenting går tapt.

const DEFAULT_QUIET_MS = 500;
const DEFAULT_LIMIT = 100;

/** JSON med sorterte nøkler – lik verdi gir lik tekst uansett nøkkelrekkefølge. */
export function stableKey(value: unknown): string {
  return JSON.stringify(value, (_k, v: unknown) => {
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const sorted: Record<string, unknown> = {};
      for (const key of Object.keys(v as Record<string, unknown>).sort()) {
        sorted[key] = (v as Record<string, unknown>)[key];
      }
      return sorted;
    }
    return v;
  });
}

export class EditHistory<T> {
  private undoStack: T[] = [];
  private redoStack: T[] = [];
  /** Tilstanden ved siste lagrede steg. */
  private committed: T | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Kalles når muligheten til å angre / gjøre om endres. */
  onChange: (() => void) | null = null;

  constructor(
    private readonly current: () => T,
    private readonly clone: (value: T) => T,
    private readonly quietMs = DEFAULT_QUIET_MS,
    private readonly limit = DEFAULT_LIMIT,
  ) {}

  get canUndo(): boolean {
    return this.undoStack.length > 0 || this.hasPending();
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0 && !this.hasPending();
  }

  /** Actual committed snapshots in chronological order, including current and redo. */
  /** Passiv visning: oppretter aldri et historikksteg. */
  snapshots(): { states: T[]; index: number } {
    const states = [...this.undoStack, this.clone(this.current()), ...[...this.redoStack].reverse()];
    return { states: states.map(x => this.clone(x)), index: this.undoStack.length };
  }
  get undoCount(): number {
    return this.undoStack.length;
  }

  /** Nytt bilde (eller redigeringer lastet): tøm historikken. */
  reset(state: T): void {
    this.clearTimer();
    this.undoStack = [];
    this.redoStack = [];
    this.committed = this.clone(state);
    this.notify();
  }

  /** En endring er gjort. */
  touched(): void {
    if (this.committed === null) return;
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      this.checkpoint();
    }, this.quietMs);
    this.notify();
  }

  /** Lagre ventende endringer som et steg med en gang. */
  flush(): void {
    if (!this.timer) return;
    this.clearTimer();
    this.checkpoint();
  }

  /** Returnerer tilstanden å gå tilbake til, eller `null` hvis det ikke er noe å angre. */
  undo(): T | null {
    this.flush();
    const previous = this.undoStack.pop();
    if (previous === undefined) return null;
    this.redoStack.push(this.clone(this.current()));
    this.committed = previous;
    this.notify();
    return this.clone(previous);
  }

  redo(): T | null {
    this.flush();
    const next = this.redoStack.pop();
    if (next === undefined) return null;
    this.undoStack.push(this.clone(this.current()));
    this.committed = next;
    this.notify();
    return this.clone(next);
  }

  private checkpoint(): void {
    if (this.committed === null) return;
    const now = this.current();
    if (stableKey(now) === stableKey(this.committed)) {
      this.notify();
      return;
    }
    this.undoStack.push(this.committed);
    if (this.undoStack.length > this.limit) this.undoStack.shift();
    this.redoStack = [];
    this.committed = this.clone(now);
    this.notify();
  }

  private hasPending(): boolean {
    return this.timer !== null;
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private notify(): void {
    this.onChange?.();
  }
}
