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

/**
 * The element's defaults, as `:host` rules (see `#styleHost`):
 *
 * - `display: block`. Not for `[hidden]`: an author `:host` rule would beat the browser's own
 *   `display: none` for it. `hidden="until-found"` keeps the block, because the browser hides that
 *   one with `content-visibility` instead, which needs the block box.
 * - `position: relative`, which makes the element the containing block of the poster that covers
 *   the canvas. Here, core's `ensurePositioned` finds a position already set and never writes its
 *   inline one, so the page's CSS can change the position at any time.
 */
const HOST_CSS =
  ':host(:not([hidden])),:host([hidden="until-found" i]){display:block}:host{position:relative}';

/**
 * Each document's sheet of `HOST_CSS`. A `:host` rule is the weakest thing an author stylesheet
 * can say about an element: the cascade settles a shadow tree against the tree outside it before
 * it compares layers, specificity or order, and for normal declarations the outside wins. So any
 * page rule beats it, a plain `wave-3d { display: none }`, a `:where()` one and one in an `@layer`
 * (Tailwind 4's `hidden`) included, and an element nothing styles is still a block.
 *
 * It replaced an inline `display: block`, which beat every one of those: a stylesheet that hid the
 * element to hold back its lazy start never applied, and the wave mounted while hidden. A rule in
 * a sheet adopted by the document would not have been enough either: it outranks any author rule
 * in a layer, and one of zero specificity.
 *
 * Constructed and adopted rather than a `<style>` element, which a strict CSP `style-src` blocks.
 * One per document, because a constructed sheet can only be adopted in the document it was made
 * for. Null where the browser has no constructable stylesheets (Safari before 16.4) or the
 * document has no window.
 */
const hostSheets = new WeakMap<Document, CSSStyleSheet | null>();

function hostSheet(doc: Document): CSSStyleSheet | null {
  let sheet = hostSheets.get(doc);
  if (sheet === undefined) {
    sheet = null;
    try {
      const view = doc.defaultView;
      if (view && "adoptedStyleSheets" in view.ShadowRoot.prototype) {
        sheet = new view.CSSStyleSheet();
        sheet.replaceSync(HOST_CSS);
      }
    } catch {
      sheet = null;
    }
    hostSheets.set(doc, sheet);
  }
  return sheet;
}

/** Marks this package's element classes, so another copy of the package counts as the same element. */
const BRAND = Symbol.for("@wave3d/element");

/**
 * `<wave-3d>` — the framework-agnostic drop-in (Vue/Svelte/plain HTML). Renders into its light DOM,
 * and is `display: block; position: relative` unless the page's CSS says otherwise (see `HOST_CSS`).
 * Attributes: `config` (JSON), `src` (URL to a config JSON), `preset` (name), `poster`,
 * `poster-fit` (`fill` | `cover` | `contain`), `fade-ms`, `paused`, `lazy`, `webgl`. Also a
 * `config` property and a read-only `handle` getter. Emits `wave3d-ready` (detail = renderer) and
 * `wave3d-fallback` (detail = reason) events.
 */
export class Wave3DElement extends ElementBase {
  static get observedAttributes(): string[] {
    return [...OBSERVED];
  }

  /** See `register`: how a tag defined by another copy of this package is told apart. */
  static readonly [BRAND] = true;

  #handle: WaveHandle | null = null;
  #config: Partial<StudioConfig> = {};
  #debounce?: ReturnType<typeof setTimeout>;
  /**
   * Which connect the mount in flight belongs to. `#mount` awaits the config, and a disconnect and
   * reconnect during that await start a second mount: without this check both would finish, and
   * the first handle would be overwritten without being destroyed, a renderer nothing can reach.
   * Every connect and disconnect bumps it, so a mount that resolves after either is dropped.
   */
  #mountId = 0;
  /**
   * Bumped by every change to what the config is built from: the `config` property and every
   * attribute but `paused`. A build that resolves after a newer change is stale. An update drops
   * it, since the update that change scheduled applies the newer config. A mount still makes its
   * handle from it, then schedules that update itself: the change came when there was no handle.
   */
  #configVersion = 0;
  /**
   * The shadow root that carries the `:host` defaults: one slot and nothing else, so everything the
   * element renders stays in the light DOM, where the page's CSS reaches it as before. Closed, so
   * `shadowRoot` still reads null. Made on the first connect that has a sheet to adopt; null when
   * the markup had already given the element a shadow root.
   */
  #root?: ShadowRoot | null;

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
    this.#configChanged();
  }

  connectedCallback(): void {
    // The inline default is only the fallback now, for where the `:host` one can't be had, and it
    // still never overrides a display the page set inline.
    if (!this.#styleHost() && !this.style.display) this.style.display = "block";
    void this.#mount(++this.#mountId);
  }

  /**
   * Put the `:host` defaults in place, before the mount reads the element's position. On every
   * connect, not just the first: moving the element to another document empties its shadow root's
   * adopted sheets, and only a sheet made for that document can go back in. False where there is
   * no sheet, or no shadow root of our own for it.
   */
  #styleHost(): boolean {
    const sheet = hostSheet(this.ownerDocument);
    if (!sheet) return false;
    if (this.#root === undefined) {
      try {
        this.#root = this.attachShadow({ mode: "closed" });
        this.#root.append(this.ownerDocument.createElement("slot"));
      } catch {
        this.#root = null; // a shadow root declared in the markup is already there
      }
    }
    if (!this.#root) return false;
    if (!this.#root.adoptedStyleSheets.includes(sheet)) this.#root.adoptedStyleSheets = [sheet];
    return true;
  }

  disconnectedCallback(): void {
    this.#mountId++; // drop a mount still waiting for its config
    clearTimeout(this.#debounce);
    this.#handle?.destroy();
    this.#handle = null;
  }

  attributeChangedCallback(name: string): void {
    if (name !== "paused") this.#configChanged();
    else if (this.#boolAttr("paused")) this.#handle?.pause();
    else this.#handle?.play(); // with no handle yet, the mount reads the attribute itself
  }

  async #mount(id: number): Promise<void> {
    const version = this.#configVersion;
    const config = await this.#buildConfig();
    // Disconnected while the config resolved, or connected again, which started a newer mount.
    if (id !== this.#mountId || !this.isConnected) return;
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
    // A change while the config resolved had no handle to update, and may have come too late for
    // `config` (a `src` already being fetched, say).
    if (version !== this.#configVersion) this.#scheduleUpdate();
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

  /** The config's sources changed: update a live handle, or leave it to the mount in flight. */
  #configChanged(): void {
    this.#configVersion++;
    if (this.#handle) this.#scheduleUpdate();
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
    const version = this.#configVersion;
    const config = await this.#buildConfig();
    // Destroyed or remounted while the config resolved, or changed again since: the update that
    // change scheduled has the newer config, and this one must not land after it.
    if (this.#handle !== handle || version !== this.#configVersion) return;
    handle.set(config);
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

/**
 * Define the element under `tag`. Importing the package has already defined `<wave-3d>`, so this
 * is for a tag of your own: `register("my-wave")` defines `<my-wave>` as well.
 *
 * Idempotent: a tag that already holds this element, from this copy of the package or another,
 * returns quietly. A tag that some other element holds throws. Every tag but `wave-3d` gets a
 * subclass of its own, because a registry takes each constructor under one name only and
 * `<wave-3d>` has {@link Wave3DElement}. A no-op where there is no `customElements` (SSR, Node).
 */
export function register(tag = "wave-3d"): void {
  if (typeof window === "undefined" || typeof customElements === "undefined") return;
  const existing = customElements.get(tag);
  if (existing) {
    if (BRAND in existing) return;
    throw new Error(`register("${tag}"): <${tag}> is already defined by another element.`);
  }
  customElements.define(tag, tag === "wave-3d" ? Wave3DElement : class extends Wave3DElement {});
}

// Self-register on import so a bare `import "@wave3d/element"` makes <wave-3d> work. Guarded so
// importing under Node (SSR) is a no-op rather than a ReferenceError, and quiet when the tag is
// already taken: by another copy of this package that got there first, or by anything else.
if (typeof customElements !== "undefined" && !customElements.get("wave-3d")) register();

export type {
  StudioConfig,
  WaveHandle,
  WaveRenderer,
  FallbackReason,
  SnapshotOptions,
} from "@wave3d/core";
