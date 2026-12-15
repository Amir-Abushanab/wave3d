import type { LightConfig, StudioConfig } from "../config/model";
import type { WaveRenderer, WaveRendererOptions } from "../renderer/WaveRenderer";
import type { TiltStatus } from "../renderer/tilt";
import { probeWebGL, hasWebGPU, prefersReducedMotion, prefersReducedData } from "./probe";
import { setupPoster, ensurePositioned, type Poster, type PosterFit } from "./poster";

export type { PosterFit } from "./poster";

/** Why the shell showed the poster instead of a live wave. */
export type FallbackReason =
  | "no-webgl"
  /** WebGL exists, but it is a software rasteriser — the poster is the better answer. Distinct from
   *  `"no-webgl"` on purpose: a page that wants to say "your browser cannot do this" and one that
   *  wants to say "this machine has no GPU" are different messages. */
  | "software-renderer"
  | "reduced-motion"
  | "save-data"
  | "context-lost"
  | "load-error";

/** poster → loading → running, or → fallback (permanent poster). */
export type WaveState = "poster" | "loading" | "running" | "fallback";

/** The heavy module fetched on upgrade. */
type CoreModule = typeof import("../core-loader");

export interface WaveOptions {
  /** Poster URL / data-URI. Defaults to adopting the container's `<img data-wave3d-poster>` (SSR). */
  poster?: string;
  /** Poster `object-fit`. Default `"fill"` — matches the canvas (which renders edge-to-edge at the
   *  container's aspect), so a poster captured at that aspect hands off with no visible jump. Use
   *  `"cover"` to crop a different-aspect placeholder instead of stretching it. See {@link PosterFit}. */
  posterFit?: PosterFit;
  /** Wait until the container nears the viewport before fetching the engine. Default true. */
  lazy?: boolean;
  /** IntersectionObserver margin for the lazy trigger. Default "200px". */
  rootMargin?: string;
  /**
   * - `"auto"` (default) — probe, and upgrade only onto a GPU. A software rasteriser (SwiftShader,
   *   llvmpipe) keeps the poster and reports `"software-renderer"`: it can technically run the
   *   wave, at around 2 fps with seconds of blocked main thread, which is worse for the page than
   *   the still it already has.
   * - `"force"` — skip the probe entirely and upgrade regardless. This is the escape hatch if you
   *   genuinely want the live render on a software renderer.
   * - `"off"` — stay a poster. THIS is how you decline the upgrade; `paused` does not, it keeps the
   *   whole renderer and only stops the frames.
   */
  webgl?: "auto" | "force" | "off";
  /**
   * Which renderer backend to use.
   *
   * - `"webgl"` (default) — the GLSL renderer. Nothing extra is downloaded.
   * - `"webgpu"` — the TSL renderer, which itself falls back to a WebGL2 backend where WebGPU is
   *   unavailable, so it always renders.
   * - `"auto"` — WebGPU where an adapter can be acquired, else the GLSL renderer.
   *
   * Anything other than `"webgl"` fetches a separate ~197 KB (gzipped) chunk holding three's node
   * system, so it is opt-in rather than the default. See `renderer/gpu-loader.ts`.
   */
  backend?: "webgl" | "webgpu" | "auto";
  /** Forward prefers-reduced-motion to the renderer (freezes to a full static frame). Default true. */
  respectReducedMotion?: boolean;
  /** With reduced motion: "static" upgrades to a frozen frame; "poster" stays a poster. Default "static". */
  reducedMotionBehavior?: "static" | "poster";
  /** Keep a permanent poster when the user has Save-Data on. Default true. */
  respectSaveData?: boolean;
  /** Poster→canvas crossfade duration (ms). Default 300. */
  fadeMs?: number;
  /**
   * Start paused.
   *
   * This stops FRAMES; it does not decline the upgrade. The engine is still fetched, the renderer
   * still builds, `wave3d-ready` still fires, state still reaches `"running"` and the poster is
   * still swapped out for a (static) canvas. If what you want is "keep the still and do nothing",
   * that is `webgl: "off"`.
   */
  paused?: boolean;
  onReady?(renderer: WaveRenderer): void;
  onFallback?(reason: FallbackReason): void;
  onStateChange?(state: WaveState): void;
  /** Seam for the standalone/CDN build to supply the core synchronously (three already bundled). */
  loadCore?(): Promise<CoreModule>;
}

export interface SnapshotOptions {
  /** Image MIME type. Default `"image/webp"`. */
  type?: string;
  /** Encoder quality 0–1 for lossy types. */
  quality?: number;
  /** Render with a transparent background. Default true. */
  transparent?: boolean;
  /** Render a fixed animation-time for a reproducible frame (default: the live frame). Poster
   *  captures should pass `0` — the frame the wave opens on, so the file doesn't churn per capture. */
  time?: number;
}

export interface WaveHandle {
  readonly state: WaveState;
  readonly renderer: WaveRenderer | null;
  /** Capture the current live frame as an image Blob (a poster you can host/cache). Resolves `null`
   *  until the wave is running (poster / fallback / pre-upgrade) — wait for {@link WaveOptions.onReady}
   *  (or the element's `wave3d-ready` event) first. */
  snapshot(options?: SnapshotOptions): Promise<Blob | null>;
  /** Merge a partial config. Staged before upgrade; after, setConfig() then refreshPlayback(). */
  set(config: Partial<StudioConfig>): void;
  /** Feed a `custom:<name>` interaction input for `custom:*` bindings. Staged (last value per name)
   *  before upgrade and replayed once the renderer is live; a no-op if no binding consumes it. */
  setInteractionInput(name: string, value: number): void;
  /** Replace the scene's lights, cheaply: only the light uniforms are pushed, where {@link set}
   *  re-normalises the whole config and re-seats the camera. Safe to call every frame, which is
   *  what a light that follows something on the page (a button, the cursor) needs; give such a
   *  light a `spread` so its pool keeps one size on screen however deep the surface runs. Staged
   *  before upgrade and applied with the config once the renderer is live. */
  setLights(lights: LightConfig[]): void;
  /**
   * Explicitly ask for the device-orientation sensor. OPTIONAL, and on iOS it opens a modal
   * permission dialog — nothing calls it for you, and a decorative scene should simply go without
   * tilt on that platform rather than interrupt the reader. CALL IT FROM A USER GESTURE: iOS 13+
   * grants the sensor only from inside a tap handler.
   *
   * Before the wave has upgraded there is no renderer to ask, so the request is REMEMBERED and
   * replayed on upgrade; that replay is no longer inside the gesture, so on iOS it resolves false
   * and the reader taps again. Gate the button on {@link WaveOptions.onReady} (or the element's
   * `wave3d-ready` event) and the first tap is the only tap.
   */
  enableTilt(): Promise<boolean>;
  /** Where the tilt sensor stands. `"prompt"` is exactly when a tap-to-enable affordance helps. */
  tiltStatus(): TiltStatus;
  /** Take the next orientation reading as the neutral pose (the reader has changed grip). */
  recenterTilt(): void;
  play(): void;
  pause(): void;
  /** Safe to call in any state: aborts a pending upgrade, disposes the renderer, and removes the
   *  poster it made. An adopted SSR poster stays in place, showing, for the next mount. */
  destroy(): void;
}

/**
 * The shell implementation. `loadCore` is an explicit parameter (not read from options) so the
 * standalone/CDN build can pass a synchronous core and NOT bundle the dynamic-import path — its
 * output stays a single file. The public {@link createWave} supplies the dynamic-import default.
 */
type RendererCtor = new (
  container: HTMLElement,
  config: StudioConfig,
  options: WaveRendererOptions,
) => WaveRenderer;

/**
 * Fetches the TSL/WebGPU backend.
 *
 * INJECTED rather than referenced directly, so a build that cannot code-split — the single-file
 * standalone, which the studio inlines as one Blob into exported embed HTML — can supply a loader
 * that never mentions the module. Left as a default `import()` inside this file, the bundler would
 * inline the whole node system into that artifact: measured at 419 KB gzipped against 197 KB.
 */
export type GpuLoader = () => Promise<{ WaveRendererGPU: RendererCtor }>;

/** The stub for WebGL-only builds: refuses, and the caller falls back to the GLSL renderer. */
export const noGpuBackend: GpuLoader = () =>
  Promise.reject(new Error("This build ships the WebGL renderer only."));

export function createWaveImpl(
  loadCore: () => Promise<CoreModule>,
  loadGpu: GpuLoader,
  container: HTMLElement,
  config: Partial<StudioConfig>,
  options: WaveOptions,
): WaveHandle {
  /** Pick the renderer class, fetching the TSL backend only when it is actually wanted. */
  const resolveBackend = async (): Promise<RendererCtor> => {
    const glsl = async (): Promise<RendererCtor> =>
      (await loadCore()).WaveRenderer as unknown as RendererCtor;
    if (backend === "webgl") return glsl();
    if (backend === "auto" && !(await hasWebGPU())) return glsl();
    try {
      return (await loadGpu()).WaveRendererGPU;
    } catch {
      // A missing chunk or an unusable adapter is not fatal: the GLSL renderer draws the same scene.
      return glsl();
    }
  };
  const {
    lazy = true,
    rootMargin = "200px",
    webgl = "auto",
    backend = "webgl",
    respectReducedMotion = true,
    reducedMotionBehavior = "static",
    respectSaveData = true,
    fadeMs = 300,
  } = options;

  let state: WaveState = "poster";
  let renderer: WaveRenderer | null = null;
  let staged: Partial<StudioConfig> = { ...config };
  if (options.paused !== undefined) staged.paused = options.paused;
  // Interaction inputs fed before the renderer exists — last value per name, replayed on upgrade.
  const stagedInputs = new Map<string, number>();
  /** enableTilt() called before the upgrade — replayed once the renderer exists (see WaveHandle). */
  let tiltRequested = false;

  let aborted = false;
  /** True while a renderer that has been built runs its `init()`: see `destroy()`. */
  let starting = false;
  let io: IntersectionObserver | null = null;
  let lostTimer: ReturnType<typeof setTimeout> | undefined;
  let lossCount = 0;

  ensurePositioned(container);
  const poster: Poster | null = setupPoster(container, options.poster, options.posterFit);

  function setState(next: WaveState): void {
    if (state === next) return;
    state = next;
    options.onStateChange?.(next);
  }

  function fallback(reason: FallbackReason): void {
    setState("fallback");
    poster?.show();
    options.onFallback?.(reason);
  }

  function onContextRestored(): void {
    clearTimeout(lostTimer); // three rebuilt the context in time; stay live
  }

  function onContextLost(): void {
    lossCount += 1;
    clearTimeout(lostTimer);
    if (lossCount >= 2) {
      teardownRenderer();
      fallback("context-lost");
      return;
    }
    // three (WaveRenderer) tries to restore; if it hasn't within ~4s, give up to the poster.
    lostTimer = setTimeout(() => {
      teardownRenderer();
      fallback("context-lost");
    }, 4000);
  }

  function teardownRenderer(): void {
    if (!renderer) return;
    const canvas = renderer.renderer.domElement;
    canvas.removeEventListener("webglcontextlost", onContextLost);
    canvas.removeEventListener("webglcontextrestored", onContextRestored);
    renderer.dispose();
    renderer = null;
  }

  async function upgrade(): Promise<void> {
    setState("loading");
    let core: CoreModule;
    try {
      core = await loadCore();
    } catch {
      if (!aborted) fallback("load-error");
      return;
    }
    if (aborted) return;

    // The TSL backend lives behind its own dynamic import so `three/webgpu` never enters the eager
    // graph. If that chunk fails to load, or WebGPU turns out to be unusable under "auto", fall
    // back to the GLSL renderer rather than the poster — it renders the same scene either way.
    const Backend = await resolveBackend();
    if (aborted) return; // destroyed while the backend loaded: build nothing
    // Read the staged config only now, so what set() staged while the backend loaded is in it.
    const full: StudioConfig = { ...core.createDefaultConfig(), ...staged };
    // precompile: the first frame waits for its shaders to compile in the background (init()).
    const rendererOptions: WaveRendererOptions = { respectReducedMotion, precompile: true };
    const next = new Backend(container, full, rendererOptions);
    renderer = next;
    starting = true;
    try {
      await next.init(); // no-op on WebGL; starts the backend on WebGPU
    } finally {
      starting = false;
      if (aborted) next.dispose(); // destroy() came during init and left the dispose to here
    }
    if (aborted) return;
    const canvas = renderer.renderer.domElement;
    canvas.addEventListener("webglcontextlost", onContextLost, false);
    canvas.addEventListener("webglcontextrestored", onContextRestored, false);
    renderer.start();
    for (const [name, value] of stagedInputs) renderer.setInteractionInput(name, value);
    if (tiltRequested) void renderer.enableTilt();
    setState("running");
    options.onReady?.(renderer);

    if (poster) {
      // Crossfade only after two frames, so the wave has definitely painted first.
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          if (!aborted && renderer) poster.fadeOut(fadeMs);
        }),
      );
    }
  }

  function probeAndUpgrade(): void {
    if (aborted) return;
    if (webgl === "auto") {
      // One probe, two outcomes. Software is NOT folded into "no-webgl": the consumer asked to be
      // told why, and "this machine has no GPU" is a different thing to say than "your browser
      // cannot do this".
      const probe = probeWebGL();
      if (probe === "none") return fallback("no-webgl");
      if (probe === "software") return fallback("software-renderer");
    }
    void upgrade();
  }

  function begin(): void {
    // Permanent-poster gates (checked before any lazy wait or engine fetch).
    if (webgl === "off") return; // deliberate poster-only mode — stay "poster", no fallback callback
    if (respectSaveData && prefersReducedData()) return fallback("save-data");
    if (respectReducedMotion && reducedMotionBehavior === "poster" && prefersReducedMotion()) {
      return fallback("reduced-motion");
    }
    if (lazy && typeof IntersectionObserver !== "undefined") {
      io = new IntersectionObserver(
        (entries) => {
          if (entries.some((e) => e.isIntersecting)) {
            io?.disconnect();
            io = null;
            probeAndUpgrade();
          }
        },
        { rootMargin },
      );
      io.observe(container);
    } else {
      probeAndUpgrade();
    }
  }

  const handle: WaveHandle = {
    get state() {
      return state;
    },
    get renderer() {
      return renderer;
    },
    snapshot(opts = {}) {
      if (!renderer) return Promise.resolve(null);
      const { type = "image/webp", quality, transparent = true, time } = opts;
      return renderer.captureImage(type, transparent, quality, time);
    },
    set(next) {
      if (renderer) {
        renderer.setConfig({ ...renderer.getConfig(), ...next });
        renderer.refreshPlayback(); // setConfig doesn't re-evaluate `paused` on its own
      } else {
        staged = { ...staged, ...next };
      }
    },
    setInteractionInput(name, value) {
      if (renderer) renderer.setInteractionInput(name, value);
      else stagedInputs.set(name, value);
    },
    setLights(lights) {
      if (renderer) renderer.setLights(lights);
      else staged = { ...staged, lights };
    },
    enableTilt() {
      if (renderer) return renderer.enableTilt();
      tiltRequested = true;
      return Promise.resolve(false);
    },
    tiltStatus() {
      return renderer?.tiltStatus() ?? "prompt";
    },
    recenterTilt() {
      renderer?.recenterTilt();
    },
    play() {
      if (renderer) {
        renderer.getConfig().paused = false;
        renderer.refreshPlayback();
      } else {
        staged.paused = false;
      }
    },
    pause() {
      if (renderer) {
        renderer.getConfig().paused = true;
        renderer.refreshPlayback();
      } else {
        staged.paused = true;
      }
    },
    destroy() {
      aborted = true;
      io?.disconnect();
      io = null;
      clearTimeout(lostTimer);
      if (starting && renderer) {
        // Mid-init, the dispose waits for upgrade(), once init settles: the WebGPU backend's init
        // carries on after its await and would draw onto a renderer disposed under it. Its canvas
        // leaves the page now, so a reconnect never finds two.
        renderer.renderer.domElement.remove();
        renderer = null;
      } else {
        teardownRenderer();
      }
      poster?.remove();
    },
  };

  begin();
  return handle;
}

/**
 * Mount a self-optimizing wave into a container: shows a poster immediately, then — lazily, and only
 * when the browser can actually run it — fetches the engine, builds the renderer, and crossfades in.
 * Falls back to the poster on no-WebGL / save-data / reduced-motion / context-loss / load errors.
 * No static three import: the engine arrives via a dynamic import, so the shell stays tiny.
 */
export function createWave(
  container: HTMLElement,
  config: Partial<StudioConfig> = {},
  options: WaveOptions = {},
): WaveHandle {
  return createWaveImpl(
    options.loadCore ?? (() => import("../core-loader")),
    () => import("../renderer/gpu-loader"),
    container,
    config,
    options,
  );
}

/** The drop-in embed contract: an alias of {@link createWave}. */
export const mountWave = createWave;
