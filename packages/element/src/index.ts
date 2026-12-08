import { createWave } from "@wave3d/core";
import type {
  StudioConfig,
  TiltStatus,
  WaveHandle,
  WaveOptions,
  WaveRenderer,
  FallbackReason,
} from "@wave3d/core";

const OBSERVED = [
  "config",
  "src",
  "preset",
  "poster",
  "poster-fit",
  "paused",
  "lazy",
  "webgl",
  "backend",
] as const;

// SSR-safe base: `class extends HTMLElement` evaluates HTMLElement at import time, which throws
// under Node. Fall back to a dummy base there — the element is never instantiated server-side
// (register() is guarded), so the missing DOM methods are never called.
const ElementBase: typeof HTMLElement =
  typeof HTMLElement !== "undefined"
    ? HTMLElement
    : (function Wave3DElementBase() {} as unknown as typeof HTMLElement);

/** The default-display sheet, one per tag name: `register()` takes a custom tag. */
const defaultStyles = new Map<string, CSSStyleSheet>();

/**
 * Give the element its default `display: block` from a stylesheet rule rather than an inline style.
 * An inline style beats every stylesheet, so a page could not hide the element short of
 * `!important`, and hiding it is how a page holds back the lazy start, which waits for the element
 * to have a box. As a zero-specificity rule, it loses to any selector the page writes for the
 * element.
 *
 * The sheet is adopted into the root the element is connected in: the document, or the shadow root
 * of a component it sits inside. A constructed sheet, not a `<style>` element, so a strict CSP
 * `style-src` cannot block it. Returns false where constructable stylesheets are missing (Safari
 * before 16.4) or the root refuses the sheet (an element moved into another document).
 */
function adoptDefaultStyle(el: HTMLElement): boolean {
  const root = el.getRootNode() as Document | ShadowRoot;
  if (typeof CSSStyleSheet === "undefined" || !root.adoptedStyleSheets) return false;
  try {
    const tag = el.localName;
    let sheet = defaultStyles.get(tag);
    if (!sheet) {
      const t = CSS.escape(tag);
      sheet = new CSSStyleSheet();
      // `:where()` keeps the specificity at zero. `hidden` is left to the browser's own
      // `display: none`, except `until-found`, which the browser hides with `content-visibility`
      // instead and which needs the block box to do it.
      sheet.replaceSync(`:where(${t}:not([hidden]),${t}[hidden="until-found" i]){display:block}`);
      defaultStyles.set(tag, sheet);
    }
    // First in the list, so the other adopted sheets outrank it too.
    if (!root.adoptedStyleSheets.includes(sheet)) {
      root.adoptedStyleSheets = [sheet, ...root.adoptedStyleSheets];
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * `<wave-3d>` — the framework-agnostic drop-in (Vue/Svelte/plain HTML). Light DOM, `display:block`
 * by default from a zero-specificity stylesheet rule, so the page's own CSS can override it.
 * Attributes: `config` (JSON), `src` (URL to a config JSON), `preset` (name), `poster`,
 * `poster-fit` (`fill` | `cover` | `contain`), `fade-ms`, `paused`, `lazy`, `webgl`. Also a
 * `config` property and a read-only `handle` getter. Emits `wave3d-ready` (detail = renderer) and
 * `wave3d-fallback` (detail = reason) events.
 */
export class Wave3DElement extends ElementBase {
  static get observedAttributes(): string[] {
    return [...OBSERVED];
  }

  #handle: WaveHandle | null = null;
  #config: Partial<StudioConfig> = {};
  #debounce?: ReturnType<typeof setTimeout>;

  /** The live shell handle (null before connect / after disconnect). */
  get handle(): WaveHandle | null {
    return this.#handle;
  }

  /**
   * Explicitly ask for the device-orientation sensor. OPTIONAL, and on iOS it opens a modal
   * permission dialog — nothing calls it for you, and a decorative scene should simply go without
   * tilt there. CALL IT FROM A USER GESTURE (iOS grants the sensor only from inside a tap handler)
   * and only once `wave3d-ready` has fired — before that there is no renderer to ask, and the replayed
   * request has left the gesture.
   */
  enableTilt(): Promise<boolean> {
    return this.#handle?.enableTilt() ?? Promise.resolve(false);
  }

  /** Where the tilt sensor stands. `"prompt"` is exactly when a tap-to-enable affordance helps. */
  tiltStatus(): TiltStatus {
    return this.#handle?.tiltStatus() ?? "prompt";
  }

  /** Take the next orientation reading as the neutral pose (the reader has changed grip). */
  recenterTilt(): void {
    this.#handle?.recenterTilt();
  }

  /** Programmatic config, merged last (over the `preset`/`src`/`config` attributes). */
  get config(): Partial<StudioConfig> {
    return this.#config;
  }
  set config(value: Partial<StudioConfig>) {
    this.#config = value ?? {};
    this.#scheduleUpdate();
  }

  connectedCallback(): void {
    // Inline only where the sheet can't be adopted, and never over a display the page set inline.
    if (!adoptDefaultStyle(this) && !this.style.display) this.style.display = "block";
    void this.#mount();
  }

  disconnectedCallback(): void {
    clearTimeout(this.#debounce);
    this.#handle?.destroy();
    this.#handle = null;
  }

  attributeChangedCallback(name: string): void {
    if (!this.#handle) return;
    if (name === "paused") {
      if (this.#boolAttr("paused")) this.#handle.pause();
      else this.#handle.play();
    } else {
      this.#scheduleUpdate();
    }
  }

  async #mount(): Promise<void> {
    const config = await this.#buildConfig();
    if (!this.isConnected) return; // disconnected while the config resolved
    const options: WaveOptions = {
      poster: this.getAttribute("poster") ?? undefined,
      posterFit: (this.getAttribute("poster-fit") as WaveOptions["posterFit"]) ?? undefined,
      fadeMs: this.#numAttr("fade-ms"),
      lazy: this.#boolAttr("lazy"),
      webgl: (this.getAttribute("webgl") as WaveOptions["webgl"]) ?? undefined,
      // Default "webgl": anything else fetches the TSL backend chunk, so it stays opt-in.
      backend: (this.getAttribute("backend") as WaveOptions["backend"]) ?? undefined,
      paused: this.#boolAttr("paused"),
      onReady: (renderer: WaveRenderer) =>
        this.dispatchEvent(new CustomEvent("wave3d-ready", { detail: renderer })),
      onFallback: (reason: FallbackReason) =>
        this.dispatchEvent(new CustomEvent("wave3d-fallback", { detail: reason })),
    };
    this.#handle = createWave(this, config, options);
  }

  /** default ← preset ← src JSON ← config attribute ← config property. */
  async #buildConfig(): Promise<Partial<StudioConfig>> {
    let base: Partial<StudioConfig> = {};
    const presetName = this.getAttribute("preset");
    if (presetName) {
      const { PRESETS } = await import("@wave3d/core/presets");
      base = PRESETS[presetName]?.() ?? {};
    }
    const src = this.getAttribute("src");
    if (src) {
      try {
        base = { ...base, ...(await fetch(src).then((r) => r.json())) };
      } catch {
        // ignore a failed/invalid config fetch — fall through to whatever we have
      }
    }
    base = { ...base, ...parseJson(this.getAttribute("config")), ...this.#config };
    return base;
  }

  #scheduleUpdate(): void {
    clearTimeout(this.#debounce);
    this.#debounce = setTimeout(() => {
      void this.#update();
    }, 50);
  }

  async #update(): Promise<void> {
    const handle = this.#handle;
    if (!handle) return;
    handle.set(await this.#buildConfig());
  }

  /**
   * A non-negative number attribute, or undefined for the shell default. Absent, unparseable and
   * negative all fall through to undefined rather than to 0: `fade-ms="0"` is a meaningful value
   * (swap with no crossfade at all), so it must not share an encoding with "not set".
   */
  #numAttr(name: string): number | undefined {
    if (!this.hasAttribute(name)) return undefined;
    const value = Number(this.getAttribute(name));
    return Number.isFinite(value) && value >= 0 ? value : undefined;
  }

  /** Presence = true; `"false"`/`"0"` = false; absent = undefined (shell default). */
  #boolAttr(name: string): boolean | undefined {
    if (!this.hasAttribute(name)) return undefined;
    const value = this.getAttribute(name);
    return value !== "false" && value !== "0";
  }
}

function parseJson(json: string | null): Partial<StudioConfig> {
  if (!json) return {};
  try {
    return JSON.parse(json) as Partial<StudioConfig>;
  } catch {
    return {};
  }
}

/** Define the element (idempotent, SSR/Node-import-safe). */
export function register(tag = "wave-3d"): void {
  if (typeof window === "undefined" || typeof customElements === "undefined") return;
  if (!customElements.get(tag)) customElements.define(tag, Wave3DElement);
}

// Self-register on import so a bare `import "@wave3d/element"` makes <wave-3d> work. Guarded so
// importing under Node (SSR) is a no-op rather than a ReferenceError.
register();

export type {
  StudioConfig,
  WaveHandle,
  WaveRenderer,
  FallbackReason,
  SnapshotOptions,
} from "@wave3d/core";
