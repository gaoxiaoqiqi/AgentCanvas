/** Which form nodes take (R-1 to R-4), apart from any drawing. */

export interface FormOptions {
  /** Zoom at which content and summary change places. */
  switchZoom: number;
  /** Half the width of the band in which the current form is kept. */
  hysteresis: number;
}

export const DEFAULT_FORMS: FormOptions = { switchZoom: 0.55, hysteresis: 0.025 };

export function nextMode(current: "full" | "summary", zoom: number, options: FormOptions): "full" | "summary" {
  if (current === "full") return zoom < options.switchZoom - options.hysteresis ? "summary" : "full";
  return zoom >= options.switchZoom + options.hysteresis ? "full" : "summary";
}

/** Milliseconds between frames from which on the browser is behind. */
export const LATE = 28;

/** How many cards to mount in one frame: fewer when frames are late, more when there is time. */
export class BatchSize {
  #size = 1;
  readonly #max: number;

  constructor(max = 6) {
    this.#max = max;
  }

  /** `work` is how long the last batch took, `interval` the time since the frame before. */
  report(work: number, interval: number): void {
    if (work > 10 || interval > LATE) this.#size = Math.max(1, Math.floor(this.#size / 2));
    else if (work < 5) this.#size = Math.min(this.#max, this.#size + 1);
  }

  get size(): number {
    return this.#size;
  }
}
