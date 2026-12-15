import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import {
  vertexShader,
  fragmentShader,
  lineFragmentShader,
  glassFragmentShader,
  glassLayerFragmentShader,
  postVertexShader,
  postFragmentShader,
  ditherFragmentShader,
  innerLightFragmentShader,
  halftoneFragmentShader,
  heatmapFragmentShader,
  paperTextureFragmentShader,
  halftoneCmykFragmentShader,
} from "./shaders";
import { WaveGeometry } from "./WaveGeometry";
import { bakePathTexture, writePathTexture } from "./wavePath";
import { ParticleField, type ParticleFrame } from "./particleField";
// Gates only — the interactivity RUNTIME (controller, applier tables, tilt sensor) is reached
// through a dynamic import in loadInteraction(), so a scene that never interacts never fetches it.
// Anything added here that pulls ./interaction statically undoes that; see interactionGates.ts.
import {
  interactionActive,
  anyPointerFxActive,
  wavePointerFxActive,
  waveRipplesActive,
  RIPPLE_SLOTS,
} from "./interactionGates";
import type { InteractionController } from "./interaction";
import type { TiltStatus } from "./tilt";

/** The lazily-fetched interactivity runtime. Held alongside the controller so the per-frame binding
 *  writes can reach the applier tables without importing them eagerly. */
type InteractionModule = typeof import("./interaction");
import {
  buildPaletteTexture,
  configurePaletteTexture,
  paletteSignature,
  PALETTE_MAPS,
  paletteMapCanvas,
  canvasToTexture,
  loadPaletteImage,
  buildBackgroundGradientCanvas,
  buildBackgroundMeshCanvas,
  buildBackgroundImageCanvas,
  drawBackgroundMediaFrame,
} from "./palette";
import { buildHeroPaletteCanvas, buildHeroPaletteTexture } from "./heroPalette";
import {
  MAX_COLORS,
  MAX_LIGHTS,
  MAX_MESH_POINTS,
  MAX_NOISE_BANDS,
  ensureStudioConfig,
  normalizeLights,
} from "../config/model";
import type {
  StudioConfig,
  WaveConfig,
  BlendMode,
  CameraFit,
  DissolveAxis,
  LightConfig,
} from "../config/model";

/** Which fragment program a wave's theme wants. */
function fragmentFor(sc: WaveConfig | undefined): string {
  if (sc?.theme === "wireframe") return lineFragmentShader;
  if (sc?.theme === "glass") return glassFragmentShader;
  return fragmentShader;
}

/** How opaque a wave's between-strand colour is. Absent is the page background at full strength (the
 *  theme as it always drew); `"transparent"` or an 8-digit hex carries its own alpha. */
function gapAlpha(color: string | undefined): number {
  if (!color) return 1;
  if (color === "transparent") return 0;
  if (/^#[0-9a-f]{8}$/i.test(color)) return parseInt(color.slice(7, 9), 16) / 255;
  return 1;
}

/** The colour half of the same field — the alpha is stripped, and `"transparent"` has no colour of
 *  its own, so it falls back to the page background it is standing in for. */
function gapColorHex(color: string | undefined): string | undefined {
  if (!color || color === "transparent") return undefined;
  return /^#[0-9a-f]{8}$/i.test(color) ? color.slice(0, 7) : color;
}

/** Dissolve axis name → the float the shaders branch on (see dissolveChunk's dissolveCoord). */
const DISSOLVE_AXIS_INDEX: Record<DissolveAxis, number> = {
  length: 0,
  width: 1,
  screenX: 2,
  screenY: 3,
};

const BASE_SEGMENTS = 220; // base segment count along the ribbon; denser = smoother (scaled down per wave — see get segments)
/** The longest frame the clock will believe, in seconds. Anything past it is a STALL — frames
 *  suspended with no `visibilitychange` to say so (an embedding webview that parks rAF, a debugger
 *  pause, the machine asleep) — and replaying a stall is a fast-forward, not motion. A ceiling, not
 *  a jitter clamp: recordings run on this same wall-clock loop, so a merely slow frame (a 4K export
 *  at 10fps) must still advance by its real length or a `loopSeconds` export stops closing. */
const MAX_FRAME_SECONDS = 1;

/** Reference frame (world units) the orthographic camera fills at cameraZoom 1. The wave is
 *  framed by mapping this FRAME_W × FRAME_H rectangle (centred on cameraTarget) onto the canvas,
 *  so a given cameraZoom / cameraTarget frames the wave the SAME at any canvas size or aspect
 *  (only the margin differs). FRAME_H = FRAME_W / (16/9) makes the reference a 16:9 rectangle.
 *  This is what makes a saved preset reproduce on anyone's screen. See {@link frameZoom} for how
 *  a canvas of a different aspect is reconciled against it. */
export const FRAME_W = 1333;
export const FRAME_H = 750;

/**
 * The responsive base zoom: how many device pixels one world unit occupies so the FRAME_W × FRAME_H
 * reference lands on a `dw × dh` (device px) canvas under `fit`, then clamped so at least
 * `minVisibleWidth` of the frame's width survives.
 *
 * Shared by the renderer (which applies it) and the studio (which inverts it to persist a
 * scroll-zoom back into config.cameraZoom) — one implementation, so the two cannot drift.
 *
 * The clamp is a pure zoom CEILING layered on top of the fit, which is what lets both knobs
 * coexist: it can only widen the view, never tighten it, so it is inert for `contain`/`width`
 * (already at or below that zoom) and bites exactly where the crop hurts — `cover`/`height` on a
 * canvas narrower than 16:9. `minVisibleWidth` 0 disables it and restores pure-fit behaviour.
 */
export function frameZoom(dw: number, dh: number, fit: CameraFit, minVisibleWidth = 0): number {
  const byWidth = dw / FRAME_W;
  const byHeight = dh / FRAME_H;
  let zoom: number;
  switch (fit) {
    case "contain": // fit the whole frame — reveals world beyond it on the long axis
      zoom = Math.min(byWidth, byHeight);
      break;
    case "width": // horizontal composition identical at every aspect
      zoom = byWidth;
      break;
    case "height":
      zoom = byHeight;
      break;
    default: // "cover" — fill both axes, crop the overflow
      zoom = Math.max(byWidth, byHeight);
  }
  if (minVisibleWidth > 0) {
    // Visible world width = dw / zoom; hold it at ≥ FRAME_W × minVisibleWidth.
    zoom = Math.min(zoom, dw / (FRAME_W * minVisibleWidth));
  }
  return zoom;
}

export interface WaveRendererOptions {
  /** Honor prefers-reduced-motion by freezing animation. Default true. */
  respectReducedMotion?: boolean;
  /**
   * Skip the intro time-ramp (the ~1s ease-in of animation on load), rendering at full speed
   * immediately. The studio passes `import.meta.env.DEV` here so a fresh renderer on every HMR
   * hot-swap doesn't replay the ease-in (which reads as a "speed up" when you tab back). Default
   * false — production embeds keep the ease-in. Ignored while paused (a paused frame is always the
   * full frame). Default false.
   */
  skipIntroRamp?: boolean;
  /**
   * Hold the first frame until `init()` has compiled the shaders in the background (WebGL; the
   * WebGPU backend always waits for `init()`). Without it a first frame on a cold shader cache waits
   * for every shader to link, holding the page's frames. `createWave` and `<wave-3d>` set it; a
   * renderer constructed directly draws at once, as before. Default false.
   */
  precompile?: boolean;
}

/**
 * Per-wave 2D palette texture (+ optional looping video). One instance per wave, so each
 * wave carries its own palette. Guarded by a signature so it only rebuilds when that wave's
 * palette actually changes (not every refresh).
 */
class WavePalette {
  texture?: THREE.Texture;
  private sig = "";
  private video?: HTMLVideoElement;
  private videoUrl = "";
  private failedUrl = "";

  constructor(
    private readonly makeVideo: (url: string) => HTMLVideoElement,
    private readonly onVideoReady: () => void,
  ) {}

  /** Rebuild this wave's palette texture from its config (video / custom image / stops /
   *  built-in map / hero LUT) and point the wave's palette uniforms at it. */
  apply(cfg: WaveConfig, uniforms: Record<string, THREE.IUniform>): void {
    const videoUrl = cfg.paletteVideoUrl;
    const url = cfg.paletteImageUrl;
    const source = cfg.paletteSource ?? "hero";
    let sig: string;
    let build: () => THREE.Texture;
    if (videoUrl) {
      this.ensureVideo(videoUrl);
      if (this.video?.readyState && this.video.readyState >= 2) {
        sig = "video|" + videoUrl;
        build = () => configurePaletteTexture(new THREE.VideoTexture(this.video!));
      } else {
        sig = "video-loading|" + videoUrl;
        build = () => buildHeroPaletteTexture();
      }
    } else if (url) {
      this.clearVideo();
      sig = "url|" + url;
      build = () => loadPaletteImage(url);
    } else if (source === "stops") {
      this.clearVideo();
      const opts = {
        stops: cfg.palette,
        edgeColor: cfg.paletteEdgeColor ?? "#8e9dff",
        edgeAmount: cfg.paletteEdgeAmount ?? 0.3,
      };
      sig = "stops|" + paletteSignature(opts);
      build = () => buildPaletteTexture(opts);
    } else if (PALETTE_MAPS[source]) {
      this.clearVideo();
      sig = "map|" + source;
      build = () => canvasToTexture(paletteMapCanvas(PALETTE_MAPS[source]));
    } else {
      this.clearVideo();
      sig = "hero";
      build = () => buildHeroPaletteTexture();
    }
    if (sig !== this.sig || !this.texture) {
      this.texture?.dispose();
      this.texture = build();
      this.sig = sig;
    }
    uniforms.uPalette.value = this.texture;
    uniforms.uUsePalette.value = cfg.usePaletteTexture === false ? 0 : 1;
    uniforms.uPaletteRaw.value = 1;
  }

  /** Play/pause this wave's palette video with the render loop. */
  syncPlayback(cfg: WaveConfig, running: boolean): void {
    const v = this.video;
    if (!v) return;
    const active =
      running &&
      cfg.gradientType !== "mesh" &&
      cfg.usePaletteTexture !== false &&
      !!cfg.paletteVideoUrl;
    if (active) void v.play().catch(() => {});
    else v.pause();
  }

  private ensureVideo(url: string): void {
    if (this.videoUrl === url || this.failedUrl === url) return;
    this.clearVideo();
    this.videoUrl = url;
    const video = this.makeVideo(url);
    video.addEventListener(
      "loadeddata",
      () => {
        this.video = video;
        this.failedUrl = "";
        this.sig = "";
        this.onVideoReady();
      },
      { once: true },
    );
    video.addEventListener(
      "error",
      () => {
        this.failedUrl = url;
        this.sig = "";
        this.onVideoReady();
      },
      { once: true },
    );
    this.video = video;
    video.load();
  }

  private clearVideo(): void {
    if (this.video) {
      this.video.pause();
      this.video.removeAttribute("src");
      this.video.load();
    }
    this.video = undefined;
    this.videoUrl = "";
  }

  dispose(): void {
    this.texture?.dispose();
    this.texture = undefined;
    this.clearVideo();
    this.failedUrl = "";
  }
}

/**
 * The uniform surface both backends expose. The GLSL path holds `THREE.IUniform`s; the TSL path
 * holds TSL uniform nodes and array wrappers. Both are written the same way — `u.uFoo.value = x`,
 * `u.uColors.value[i].set(...)` — which is what lets the ~116 config-sync writes in `refresh()`
 * stay backend-agnostic.
 */
export type WaveUniforms = Record<string, { value: unknown }>;

/** A wave material, whichever backend built it. */
export type WaveMaterial = THREE.Material & { uniforms: WaveUniforms };

/**
 * A wave's particle field, whichever backend built it.
 *
 * The TSL field is a `THREE.Sprite` where the GLSL one is a `THREE.Points` (WebGPU has no point
 * size), so the scene node is reached through `object` rather than either concrete type.
 */
export interface WaveParticleField {
  readonly object: THREE.Object3D;
  sync(cfg: NonNullable<WaveConfig["particles"]>, loopSeconds: number): void;
  frame(f: ParticleFrame, pixelRatio: number): void;
  configure(shape: {
    defines?: Record<string, string>;
    uniforms?: Record<string, { value: unknown }>;
    matrixWorld: THREE.Matrix4;
    speed: number;
    seed: number;
  }): void;
  setTime(t: number): void;
  dispose(): void;
}

type Wave = {
  mesh: THREE.Mesh;
  material: WaveMaterial;
  geometry: WaveGeometry;
  /** This wave's own 2D palette texture + optional video. */
  palette: WavePalette;
  /** This wave's own particle / dust field — created when its `particles.count` first goes >0,
   *  disposed at 0 / absent (the WavePalette lifecycle pattern). Undefined = no dust for this wave. */
  particleField?: WaveParticleField;
  /** The baked centreline LUT for this wave's `path` (absent when it has none). */
  pathTexture?: THREE.DataTexture;
  /** Signature of the points the LUT was baked from, so a drag only rewrites it when it changed. */
  pathSig?: string;
  /** Glass only: the layer-count companion (this wave's vertex stage + a coverage-only fragment),
   *  built lazily by renderGlassPasses() and rebuilt when `layerKey` no longer matches. */
  layerMaterial?: THREE.Material;
  layerKey?: string;
};

// Parse scratch: refresh() converts ~25 hex colours per wave per call (i.e. per slider input),
// so reuse one Color instead of allocating each time.
const HEX_SCRATCH = new THREE.Color();

/** Convert an sRGB hex string to a linear-space RGB vector (three's ColorManagement does the
 *  sRGB→linear conversion on parse). Exported for the studio subclass's live light-uniform push. */
export function hexToLinearVec3(hex: string, target: THREE.Vector3): THREE.Vector3 {
  // three's ColorManagement (on by default in r169) already converts the sRGB hex to
  // LINEAR when parsing the hex — its .r/.g/.b are linear. Calling
  // convertSRGBToLinear() again would double-linearize (crushing greens → everything
  // turns red), so we read the components directly.
  const c = HEX_SCRATCH.set(hex);
  return target.set(c.r, c.g, c.b);
}

/**
 * Renders a gradient "wave of light" from a {@link StudioConfig}. Framework-agnostic:
 * it needs only a DOM container and a config. The studio mutates the config in
 * place and calls `refresh()` / `rebuild()`.
 */
export class WaveRenderer {
  readonly renderer: THREE.WebGLRenderer;
  /**
   * Whether this renderer can draw yet. The WebGL backend is ready the moment it is constructed;
   * the WebGPU subclass has to `await renderer.init()` first, and `renderOnce()` throws before that.
   * The base class is always ready, so the WebGL path is unaffected.
   */
  protected ready = true;
  protected readonly scene = new THREE.Scene();
  protected readonly camera: THREE.OrthographicCamera;
  protected readonly group = new THREE.Group();
  protected composer: EffectComposer;
  protected postPass: ShaderPass;
  /** Optional bloom pass — created lazily when bloomStrength first goes >0, removed at 0. */
  private bloomPass?: UnrealBloomPass;
  private ditherPass?: ShaderPass;
  private innerLightPass?: ShaderPass;
  private halftonePass?: ShaderPass;
  private heatmapPass?: ShaderPass;
  private paperTexturePass?: ShaderPass;
  private halftoneCmykPass?: ShaderPass;
  // Reused scratch for the per-frame per-wave particle placement (updateSceneFx) — no allocation.
  private readonly fxCenter = new THREE.Vector3();
  private readonly fxRight = new THREE.Vector3();
  private readonly fxUp = new THREE.Vector3();
  protected readonly container: HTMLElement;
  private readonly respectReducedMotion: boolean;
  private readonly skipIntroRamp: boolean;

  protected config: StudioConfig;
  protected waves: Wave[] = [];

  // 2D palette textures (+ any palette videos) live per-wave — see WavePalette on each Wave.
  private backgroundTexture?: THREE.Texture;
  /** The frame behind the glass waves — allocated only once a wave asks for the glass theme. */
  private backdropTarget?: THREE.WebGLRenderTarget;
  /** How many glass layers cover each pixel. A sheet that folds over itself is thicker there, and
   *  thickness is the cue that reads as VOLUME rather than as a tinted film — but glass draws
   *  opaque, so the nearest layer wins and the fold behind it is invisible without counting. */
  private layerTarget?: THREE.WebGLRenderTarget;
  private backgroundSig = "";
  private backgroundImage?: HTMLImageElement;
  private backgroundImageUrl = "";
  private failedBackgroundImageUrl = "";
  private backgroundVideo?: HTMLVideoElement;
  private backgroundVideoUrl = "";
  private failedBackgroundVideoUrl = "";
  private backgroundVideoCanvas?: HTMLCanvasElement;
  /** Authored default camera pose, for "Reset camera". */
  protected readonly homeCamPos = new THREE.Vector3();
  protected readonly homeCamTarget = new THREE.Vector3();

  // Reused scratch for per-frame clip-plane fitting (see updateClipPlanes) — hoisted so the
  // render loop allocates nothing.
  private readonly clipBox = new THREE.Box3();
  private readonly clipSphere = new THREE.Sphere();
  private readonly clipTmpA = new THREE.Vector3();
  private readonly clipTmpB = new THREE.Vector3();

  // ---- Interaction layer (optional; fetched only when config.interaction is active) ----
  /** Created by loadInteraction() once the runtime chunk lands, disposed when interaction turns off.
   *  Stays undefined for the frames between the config turning it on and the chunk arriving. */
  protected interaction?: InteractionController;
  /** The chunk itself, kept for the applier tables. Set and cleared with `interaction`. */
  private interactionModule?: InteractionModule;
  /** A fetch already in flight, so a per-frame refresh can't start a second one. */
  private interactionLoading = false;
  /** setInteractionInput() calls made while the chunk was in flight, replayed once it lands. */
  private stagedInputs?: Map<string, number>;
  /** Set by dispose(), so an in-flight chunk can't attach listeners to a dead renderer. */
  private disposed = false;
  /** Extra ortho-zoom MULTIPLIER from a cameraZoom binding (1 = none); applied in applyZoom().
   *  Protected so the studio's writeCameraToConfig() can divide it back out (keep it out of config). */
  protected interactionZoom = 1;
  /** Extra time-offset DELTA from a timeOffset binding (0 = none); added in updateTime(). */
  private interactionTimeOffset = 0;
  /** Scene-binding out-params: appliers write into this, applyBindings() reads it back. */
  private readonly interactionSceneOut = { timeOffset: 0, zoom: 1 };

  private readonly timer = new THREE.Timer();
  private time = 0;
  private rafId = 0;
  protected running = false;
  private started = false;

  private visible = true;
  /** Read from the document, NOT assumed: the shell builds the renderer whenever the engine chunk
   *  lands, which can be after the reader has left the tab. Assumed visible, that renderer marked
   *  itself running with no frame to run on, and the `visibilitychange` that brought the reader back
   *  found nothing to restart — so the delta baseline was never reset and the first frame was handed
   *  the whole absence at once (see MAX_FRAME_SECONDS for the same stall without the event). */
  private pageVisible = document.visibilityState === "visible";
  private reducedMotion = false;
  /** Intro ramp: eases animation time 0→1 over ~1s on load (when config.introRamp). */
  private introTimeRamp = 0;

  private readonly resizeObserver: ResizeObserver;
  private readonly intersectionObserver: IntersectionObserver;
  private readonly motionQuery: MediaQueryList;
  /** Re-armed at the live devicePixelRatio on every change — see watchDpr(). */
  private dprQuery?: MediaQueryList;
  /** Pending coalesced resize (0 = none), and the metrics the last resize() actually applied. */
  private resizeRaf = 0;
  private lastResize?: { w: number; h: number; dpr: number };

  protected capturing = false;
  /** Fixed backing-buffer dimensions used by the studio's visible export frame. Embeds leave
   *  this unset and continue to resize responsively with their container and device DPR. */
  private outputSize?: { width: number; height: number };

  constructor(container: HTMLElement, config: StudioConfig, options: WaveRendererOptions = {}) {
    // Nothing drawn until init() has compiled what the first frame needs (see `precompile`).
    if (options.precompile) this.ready = false;
    this.container = container;
    this.config = ensureStudioConfig(config);
    this.respectReducedMotion = options.respectReducedMotion ?? true;
    this.skipIntroRamp = options.skipIntroRamp ?? false;

    this.renderer = this.createRenderer();
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.setClearColor(0x000000, 0);
    container.appendChild(this.renderer.domElement);

    // Resilience: if the GPU drops the context (memory pressure, sleep/wake), don't
    // let the browser hard-crash the page — prevent the default and rebuild on restore.
    this.renderer.domElement.addEventListener("webglcontextlost", this.onContextLost, false);
    this.renderer.domElement.addEventListener(
      "webglcontextrestored",
      this.onContextRestored,
      false,
    );

    // Orthographic, framed in device pixels: resize() sets the frustum to the canvas size, and
    // the mesh is scaled up so the wave overflows the frame, leaving only the twist on screen.
    // The left/right/top/bottom bounds here are placeholders overwritten by the first resize();
    // near/far are placeholders too — updateClipPlanes() refits them to the scene every frame so
    // no camera angle ever clips the wave (a fixed slab does — see updateClipPlanes).
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 10000);
    this.camera.position.set(
      config.cameraPosition.x,
      config.cameraPosition.y,
      config.cameraPosition.z,
    );
    this.camera.zoom = config.cameraZoom ?? 1;
    this.camera.lookAt(config.cameraTarget.x, config.cameraTarget.y, config.cameraTarget.z);
    this.camera.updateProjectionMatrix();
    // Remember the authored default pose so "Reset camera" returns to it (orbit mutates
    // config.cameraPosition, so we can't read it back from config later).
    this.homeCamPos.copy(this.camera.position);
    this.homeCamTarget.set(config.cameraTarget.x, config.cameraTarget.y, config.cameraTarget.z);
    this.scene.add(this.group);

    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.postPass = new ShaderPass({
      uniforms: {
        tDiffuse: { value: null },
        uResolution: { value: new THREE.Vector2(1, 1) },
        uBlurAmount: { value: config.blur },
        uBlurSamples: { value: 6 },
        uGrainAmount: { value: config.grain },
        uTime: { value: 0 },
      },
      vertexShader: postVertexShader,
      fragmentShader: postFragmentShader,
    });
    this.composer.addPass(this.postPass);
    this.composer.addPass(new OutputPass());

    this.motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    this.reducedMotion = this.respectReducedMotion && this.motionQuery.matches;
    this.motionQuery.addEventListener("change", this.onMotionChange);
    document.addEventListener("visibilitychange", this.onVisibilityChange);

    this.intersectionObserver = new IntersectionObserver(
      (entries) => {
        this.visible = entries[0]?.isIntersecting ?? true;
        this.updateRunning();
      },
      { rootMargin: "100px" },
    );
    this.intersectionObserver.observe(container);

    this.resizeObserver = new ResizeObserver(this.onResize);
    this.resizeObserver.observe(container);
    this.watchDpr(); // the CSS box can stay put while devicePixelRatio moves under it

    this.applyBackground();
    this.buildWaves();
    this.resize();
  }

  /**
   * Build the backing three renderer. Overridden by the WebGPU subclass; called from the
   * constructor, so it must not depend on subclass FIELDS (prototype methods are available during
   * `super()`, field initialisers are not).
   */
  protected createRenderer(): THREE.WebGLRenderer {
    return new THREE.WebGLRenderer({
      // antialias smooths edges; preserveDrawingBuffer keeps the drawing buffer readable so we
      // can export PNG/WebM. Both cost a little performance, but this authoring tool needs them.
      antialias: true,
      alpha: true,
      preserveDrawingBuffer: true,
      powerPreference: "high-performance",
    });
  }

  /**
   * Await any asynchronous backend startup. On WebGL it compiles the scene's and the post passes'
   * shaders in the background (`compileAsync`, `KHR_parallel_shader_compile`): a first frame drawn
   * with shaders the browser hasn't seen (a cold shader cache: a first visit, a browser or driver
   * update) waited for every link, holding the page's frames for most of a second. The WebGPU
   * subclass overrides it to `await renderer.init()` and then draw the first frame. Safe to call
   * more than once.
   */
  async init(): Promise<void> {
    if (this.ready) return;
    await this.precompile();
    this.ready = true;
    // The constructor's buildWaves()/resize() skipped their renderOnce(): draw now.
    this.resize();
    this.refresh();
  }

  /**
   * Compiles what the first frame draws without waiting on it. The composer runs once with a
   * renderer that records each draw (what, with which camera, into which target) instead of drawing:
   * each pass sets its material up as it would for a real frame (the output pass picks its defines
   * from the renderer then), so every program compiled here is the one the frame asks for. Never
   * rejects: whatever isn't compiled here compiles at the first frame, as before.
   */
  private async precompile(): Promise<void> {
    const r = this.renderer;
    const before = r.getRenderTarget();
    const draws: {
      scene: THREE.Object3D;
      camera: THREE.Camera;
      target: THREE.WebGLRenderTarget | null;
    }[] = [];
    let target: THREE.WebGLRenderTarget | null = before;
    const recorder = new Proxy(r, {
      get: (renderer, key) => {
        if (key === "render")
          return (scene: THREE.Object3D, camera: THREE.Camera) =>
            void draws.push({ scene, camera, target });
        if (key === "setRenderTarget")
          return (t: THREE.WebGLRenderTarget | null) => void (target = t);
        if (key === "getRenderTarget") return () => target;
        if (
          key === "clear" ||
          key === "clearColor" ||
          key === "clearDepth" ||
          key === "clearStencil"
        )
          return () => {};
        const value = Reflect.get(renderer, key, renderer);
        return typeof value === "function" ? value.bind(renderer) : value;
      },
    });
    const composer = this.composer as unknown as { renderer: THREE.WebGLRenderer };
    try {
      composer.renderer = recorder;
      this.updateTime();
      this.composer.render(0);
    } catch {
      // Recorded as far as it got.
    } finally {
      composer.renderer = r;
    }
    try {
      for (const d of draws) {
        r.setRenderTarget(d.target);
        await r.compileAsync(d.scene, d.camera);
      }
    } catch {
      // Compiled at the first frame instead.
    } finally {
      r.setRenderTarget(before);
    }
  }

  private get segments(): number {
    // Scale detail down as waves multiply, so total geometry stays bounded.
    const q = this.config.quality / Math.sqrt(Math.max(1, this.config.waves.length));
    return THREE.MathUtils.clamp(Math.round(BASE_SEGMENTS * q), 24, 360);
  }

  private makeUniforms(): Record<string, THREE.IUniform> {
    const colors: THREE.Vector3[] = [];
    const colorPos: number[] = [];
    for (let i = 0; i < MAX_COLORS; i++) {
      colors.push(new THREE.Vector3(1, 1, 1));
      colorPos.push(MAX_COLORS > 1 ? i / (MAX_COLORS - 1) : 0);
    }
    const meshPointPos: THREE.Vector2[] = [];
    const meshPointColor: THREE.Vector3[] = [];
    const meshPointInfluence: number[] = [];
    for (let i = 0; i < MAX_MESH_POINTS; i++) {
      meshPointPos.push(new THREE.Vector2(0.5, 0.5));
      meshPointColor.push(new THREE.Vector3(1, 1, 1));
      meshPointInfluence.push(0.65);
    }
    const lightPos: THREE.Vector3[] = [];
    const lightColor: THREE.Vector3[] = [];
    const lightIntensity: number[] = [];
    const lightSpread: number[] = Array.from({ length: MAX_LIGHTS }, () => 0);
    for (let i = 0; i < MAX_LIGHTS; i++) {
      lightPos.push(new THREE.Vector3());
      lightColor.push(new THREE.Vector3(1, 1, 1));
      lightIntensity.push(0);
    }
    const bandBounds: THREE.Vector4[] = [];
    const bandParams: THREE.Vector4[] = [];
    const bandParaPow: number[] = [];
    for (let i = 0; i < MAX_NOISE_BANDS; i++) {
      bandBounds.push(new THREE.Vector4());
      bandParams.push(new THREE.Vector4());
      bandParaPow.push(0);
    }
    // Click-ripple ring buffer (read only under POINTER_RIPPLES). Sized to RIPPLE_SLOTS.
    const rippleOrigin: THREE.Vector2[] = [];
    const rippleAge: number[] = [];
    const rippleAmp: number[] = [];
    for (let i = 0; i < RIPPLE_SLOTS; i++) {
      rippleOrigin.push(new THREE.Vector2());
      rippleAge.push(0);
      rippleAmp.push(0);
    }
    return {
      // Deformation (vertex)
      uTime: { value: 0 },
      uSpeed: { value: 0.05 },
      uSeed: { value: 0 },
      uDispFreqX: { value: 0.003234 },
      uDispFreqZ: { value: 0.00799 },
      uDispAmount: { value: 6.051 },
      uDetailFreq: { value: 0.04 },
      uDetailAmount: { value: 0 }, // 2nd displacement octave (read only under DETAIL_OCTAVE)
      uTwFreqX: { value: -0.055 },
      uTwFreqY: { value: 0.077 },
      uTwFreqZ: { value: -0.518 },
      uTwPowX: { value: 3.95 },
      uTwPowY: { value: 5.85 },
      uTwPowZ: { value: 6.33 },
      uLoopSeconds: { value: 0 }, // seamless-loop period (read only under the LOOP_MOTION define)
      // Colour + light (fragment)
      uColors: { value: colors },
      uColorPos: { value: colorPos },
      uColorCount: { value: 2 },
      uGradType: { value: 0 },
      uGradAngle: { value: 0 },
      uGradShift: { value: 0.15 },
      uMeshPointPos: { value: meshPointPos },
      uMeshPointColor: { value: meshPointColor },
      uMeshPointInfluence: { value: meshPointInfluence },
      uMeshPointCount: { value: 0 },
      uMeshSoftness: { value: 0.62 },
      uPalette: { value: null },
      uUsePalette: { value: 1 },
      uPaletteRaw: { value: 1 },
      uPaletteScale: { value: new THREE.Vector2(1, 1) },
      uPaletteOffset: { value: new THREE.Vector2(0, 0) },
      uPaletteRotation: { value: 0 },
      uDebug: { value: 0 },
      uSheen: { value: 1 },
      uRoundness: { value: 0.35 },
      uIridescence: { value: 0 },
      uDepthTint: { value: 0 }, // solid-theme depth tint (read only under DEPTH_TINT)
      uDepthTintColor: { value: new THREE.Vector3() },
      uHueShift: { value: 0 },
      uContrast: { value: 1 },
      uSaturation: { value: 1 },
      uFiberCount: { value: 90 },
      uFiberStrength: { value: 0.25 },
      uTexture: { value: 0 },
      uCreaseLight: { value: 0.15 },
      uCreaseSharpness: { value: 2.0 },
      uCreaseSoftness: { value: 1.0 },
      uEdgeFade: { value: 0.06 },
      uEdgeFeather: { value: 0.1 }, // ribbon-edge softness (read only under EDGE_FEATHER)
      // Glass theme. uBackdrop is everything drawn BEHIND this wave; it is null on the backdrop
      // pass itself, because binding a target as a texture while rendering into it is a
      // framebuffer feedback loop and the frame is undefined.
      uBackdrop: { value: null as THREE.Texture | null },
      uGlassStrength: { value: 90 },
      uGlassChroma: { value: 0.7 },
      uGlassFrost: { value: 0.08 },
      uGlassSpec: { value: 1.2 },
      uGlassVibrancy: { value: 0.05 },
      uGlassTint: { value: 0.12 },
      uGlassRimPower: { value: 1.2 },
      uGlassRipple: { value: 0 },
      uGlassRippleScale: { value: 0.012 },
      uGlassFlow: { value: 0.9 },
      uGlassPath: { value: 0.45 },
      uGlassDensity: { value: 1.2 },
      uGlassRim: { value: 0.5 },
      uGlassIrid: { value: 0 },
      uGlassFilmNm: { value: 380 },
      uGlassIor: { value: 1.45 },
      uLayers: { value: null as THREE.Texture | null },
      uGlassLayerGain: { value: 0.6 },
      uGlassFusion: { value: 0 },
      uGlassCaustic: { value: 0.4 },
      uViewAxis: { value: new THREE.Vector3(0, 0, 1) },
      // The camera's screen axes (matrixWorld columns), for a light's `spread` — see pushViewAxis().
      uViewRight: { value: new THREE.Vector3(1, 0, 0) },
      uViewUp: { value: new THREE.Vector3(0, 1, 0) },
      uOpacity: { value: 1 },
      uSquared: { value: 1 }, // "squared" deep-colour mode: square the colour in-shader (see applyBlendMode)
      // Seed from the CURRENT drawing buffer, not (1,1): resize() is the only other writer, so a wave
      // added afterwards (wave count raised, multi-wave preset/share link loaded) would keep (1,1)
      // until the next resize — and the edgeFade vignette divides gl_FragCoord by it, so
      // `1 - smoothstep(1-edgeFade, 1, sc)` collapses to 0 and the whole wave renders invisible.
      uResolution: { value: this.renderer.getDrawingBufferSize(new THREE.Vector2()) },
      uAmbient: { value: 0.45 },
      uNumLights: { value: 1 },
      uLightPos: { value: lightPos },
      uLightColor: { value: lightColor },
      uLightIntensity: { value: lightIntensity },
      uLightSpread: { value: lightSpread },
      uNumNoiseBands: { value: 0 },
      uNoiseBandBounds: { value: bandBounds },
      uNoiseBandParams: { value: bandParams },
      uNoiseBandParaPow: { value: bandParaPow },
      // Wireframe thin-line theme (used only by lineFragmentShader)
      uLineAmount: { value: 425 },
      uLineThickness: { value: 1 },
      uLineDerivativePower: { value: 0.95 },
      uLineDepthFade: { value: 1 },
      uLineSharpness: { value: 0 },
      uLineGapOpacity: { value: 1 },
      uLineLight: { value: 0 },
      uClearColor: { value: new THREE.Vector3(1, 1, 1) },
      // Interaction / pointer field. ALWAYS present in JS (read only under POINTER_FX /
      // POINTER_RIPPLES); three uploads them only when the compiled program declares them, so their
      // presence never affects a non-interactive wave (byte-identity precedent: uDetailAmount).
      // Helix (vertex, under HELIX) + wireframe rungs (line fragment, under RUNGS). Always present
      // JS-side; three uploads them only when the compiled program declares them, so a wave with no
      // helix / no rungs is untouched (byte-identity precedent: uDetailAmount).
      uHelixTurns: { value: 0 },
      uHelixRadius: { value: 0 },
      uHelixRoll: { value: 0 },
      uHelixPhase: { value: 0 },
      // The path LUT (read only under PATH). The texture itself is per wave and swapped in by
      // syncPathTexture; null until a wave actually has a path.
      uPathTex: { value: null as THREE.Texture | null },
      // Radial fan (vertex, under RADIAL). Always present JS-side; three uploads them only when the
      // compiled program declares them, so a non-radial wave is untouched (precedent: uDetailAmount).
      uRadialAmount: { value: 0 },
      uRadialArc: { value: 160 },
      uRadialSpread: { value: 1 },
      uRadialRadius: { value: 40 },
      uRadialCenter: { value: 0 },
      uRadialCone: { value: 0 },
      uRadialSwirl: { value: 0 },
      uRungAmount: { value: 0 },
      uRungThickness: { value: 1 },
      // Dissolve (both fragment shaders, under DISSOLVE). Always present JS-side; three uploads
      // them only when the compiled program declares them (precedent: uDetailAmount).
      uDissolveAmount: { value: 0 },
      uDissolveBand: { value: 0.35 },
      uDissolveScale: { value: 90 },
      uDissolveBlocky: { value: 0.6 },
      uDissolveAxis: { value: 0 },
      uDissolveReverse: { value: 0 },
      // Read only by the particle emitter (mirrored there); the wave shaders never declare it, so
      // three never uploads it to the wave program.
      uDissolveDust: { value: 1 },
      uPointer: { value: new THREE.Vector2(0, 0) }, // smoothed pointer NDC
      uPointerActive: { value: 0 }, // presence ramp × per-wave influence
      uPointerRadius: { value: 0.6 }, // falloff radius in NDC-y (config radius × 2)
      uPointerAspect: { value: 1 }, // drawing-buffer dw/dh
      uPointerAgitate: { value: 0 },
      uPointerPush: { value: 0 }, // signed membrane dome at the cursor (+ repel / − attract)
      uPointerWake: { value: 0 }, // drag-wake trough amplitude
      uPointerVel: { value: new THREE.Vector2(0, 0) }, // smoothed pointer velocity, NDC/s (wake dir)
      uShapeFlow: { value: 0 }, // ribbon-flow footprint stretch (0 = plain circle)
      uPointerThin: { value: 0 },
      uPointerHue: { value: 0 },
      uPointerLighten: { value: 0 },
      uPointerRipple: { value: 0 }, // this wave's ripple amplitude (scales the shared envelope)
      uRippleOrigin: { value: rippleOrigin },
      uRippleAge: { value: rippleAge },
      uRippleAmp: { value: rippleAmp },
    };
  }

  /** Reconcile a wave's baked path LUT with its config. The texture is rewritten in place when the
   *  points change — which is what makes dragging a control point cheap, since the alternative is
   *  rebuilding 80k vertices per frame — and disposed when a wave loses its path. */
  private syncPathTexture(wave: Wave, sc: WaveConfig): void {
    const pts = sc.path;
    if (!pts || pts.length < 2) {
      if (wave.pathTexture) {
        wave.pathTexture.dispose();
        wave.pathTexture = undefined;
        wave.pathSig = undefined;
      }
      // Left as-is rather than nulled: on the TSL backend the node must always have a texture bound,
      // and with no PATH in the variant nothing samples it either way.
      return;
    }
    const sig = JSON.stringify(pts);
    if (!wave.pathTexture) {
      wave.pathTexture = bakePathTexture(pts);
      wave.pathSig = sig;
    } else if (sig !== wave.pathSig) {
      writePathTexture(wave.pathTexture.image.data as Float32Array, pts);
      wave.pathTexture.needsUpdate = true;
      wave.pathSig = sig;
    }
    wave.material.uniforms.uPathTex.value = wave.pathTexture;
  }

  /** Vertex-shader #defines for a wave: TWIST_MOTION (per-wave animated twist wobble) and
   *  LOOP_MOTION (scene-level seamless loop). Both select #ifdef-gated code paths; an empty
   *  object compiles the default (linear-time) program. */
  private waveDefines(sc: WaveConfig | undefined): Record<string, string> {
    const defines: Record<string, string> = {};
    if (sc?.twistMotion) defines.TWIST_MOTION = "";
    if ((this.config.loopSeconds ?? 0) > 0) defines.LOOP_MOTION = "";
    // A detailAmount binding on THIS wave also needs the octave compiled (else it no-ops on a wave
    // authored at 0). Only this wave's bindings matter now (bindings are per wave).
    const bindsDetail =
      sc?.interaction?.bindings?.some((b) => b.target === "detailAmount") ?? false;
    if ((sc?.detailAmount ?? 0) !== 0 || bindsDetail) defines.DETAIL_OCTAVE = "";
    if ((sc?.depthTint ?? 0) > 0) defines.DEPTH_TINT = "";
    if ((sc?.edgeFeather ?? 0.1) !== 0.1) defines.EDGE_FEATHER = "";
    // Helix: turns/phase alone move nothing — the block only displaces via radius or roll, so those
    // two are what decide whether it's compiled at all. A helix binding counts too: driving
    // helixRadius up from an authored 0 has to have somewhere to land (as with detailAmount above).
    const bindsHelix =
      sc?.interaction?.bindings?.some((b) => b.target.startsWith("helix")) ?? false;
    if ((sc?.helixRadius ?? 0) !== 0 || (sc?.helixRoll ?? 0) !== 0 || bindsHelix) {
      defines.HELIX = "";
    }
    // Path: a wave with no centreline of its own compiles the program it always did.
    if (sc?.path && sc.path.length >= 2) defines.PATH = "";
    // Glass reads an interpolated vertex normal; the other themes keep their per-triangle one.
    if (sc?.theme === "glass") defines.VERTEX_NORMAL = "";
    // Radial fan: amount 0 is the identity mix, so it alone decides whether the block is compiled.
    // Not binding-driveable in v1 (not in WAVE_TARGET_NAMES), so no bindsRadial term is needed.
    if ((sc?.radialAmount ?? 0) !== 0) defines.RADIAL = "";
    // Rungs live in the wireframe fragment shader only; setting the define on a solid wave would
    // key a second, identical program for nothing.
    if (sc?.theme === "wireframe" && (sc.rungAmount ?? 0) > 0) defines.RUNGS = "";
    // Stripe hardening, wireframe only and only when asked for: 0 is the soft ramp the theme has
    // always drawn, and leaving the block uncompiled keeps that byte-identical.
    if (sc?.theme === "wireframe" && (sc.lineSharpness ?? 0) > 0) defines.LINE_SHARP = "";
    // Clear gaps, wireframe only: 1 is the opaque card the theme has always drawn, and leaving the
    // block uncompiled keeps that byte-identical (it also keeps the discard out of the program).
    if (sc?.theme === "wireframe" && gapAlpha(sc.lineGapColor) < 1) defines.LINE_CLEAR_GAPS = "";
    // Lighting, wireframe only and only when asked for: 0 is the flat theme, and leaving the block
    // uncompiled keeps that byte-identical (it also keeps the light uniforms out of the program).
    if (sc?.theme === "wireframe" && (sc.lineLight ?? 0) > 0) defines.LINE_LIGHT = "";
    // Dissolve: a `dissolveAmount` binding counts too — driving the front up from an authored 0
    // has to have somewhere to land (as with detailAmount / helix above).
    const bindsDissolve =
      sc?.interaction?.bindings?.some((b) => b.target === "dissolveAmount") ?? false;
    if (sc?.dissolve && ((sc.dissolve.amount ?? 0) > 0 || bindsDissolve)) defines.DISSOLVE = "";
    // Pointer field (per wave, config-only, so input never triggers a recompile). Ripples nest inside.
    if (sc && wavePointerFxActive(this.config, sc)) {
      defines.POINTER_FX = "";
      if (waveRipplesActive(this.config, sc)) defines.POINTER_RIPPLES = "";
    }
    return defines;
  }

  private addWave(): void {
    const geo = new WaveGeometry(this.segments);
    // Initialise defines/fragment/blend from the wave this material will represent, so the
    // first refresh() doesn't force a needless program recompile. Falls back to the first wave.
    const sc = this.config.waves[this.waves.length] ?? this.config.waves[0];
    const material = this.createWaveMaterial(sc);
    // Blending (incl. the squaring blend) is set from the wave's blendMode — see applyBlendMode —
    // so it survives refresh() instead of being a dead constructor flag.
    this.applyBlendMode(material, sc?.blendMode ?? "squared");
    const mesh = new THREE.Mesh(geo.geometry, material);
    mesh.frustumCulled = false;
    this.group.add(mesh);
    const palette = new WavePalette(
      (url) => this.createLoopingVideo(url),
      () => {
        this.updatePaletteTextures();
        this.syncVideoPlayback();
        if (!this.running) this.renderOnce();
      },
    );
    this.waves.push({ mesh, material, geometry: geo, palette });
  }

  /**
   * Build the material for one wave. The GLSL backend compiles a ShaderMaterial with `#define`
   * variants; the WebGPU subclass builds a TSL node graph instead. Both expose the same `uniforms`
   * surface, so everything downstream in `refresh()` is shared.
   */
  protected createWaveMaterial(sc: WaveConfig | undefined): WaveMaterial {
    return new THREE.ShaderMaterial({
      uniforms: this.makeUniforms(),
      // TWIST_MOTION / LOOP_MOTION select variant vertex-shader paths. Toggled live in refresh().
      defines: this.waveDefines(sc),
      vertexShader,
      // solid theme = surfaceColor shader; wireframe theme = thin-line shader.
      // Swapped live in refresh() when the wave's theme changes.
      fragmentShader: fragmentFor(sc),
      // Glass draws OPAQUE with depth write on: the see-through is sampled from the backdrop, not
      // blended. That is what keeps overlapping sheets robust — no sorting, no order dependence.
      transparent: sc?.theme !== "glass",
      depthTest: true,
      depthWrite: true,
      side: THREE.DoubleSide,
    }) as unknown as WaveMaterial;
  }

  /**
   * The glass LAYER-COUNT companion for one wave: the same vertex program on the same uniforms
   * object (shared by reference, so every per-frame write reaches it), with a fragment that only
   * marks coverage. Drawn additively with depth off, so every fold over a pixel adds up.
   *
   * A stock override material could not stand in for this: its vertex stage knows nothing of the
   * deformation and it culls back faces, so the count came out for the rest-pose plane — measured
   * at a tenth of the real silhouette on the Liquid Glass preset. The WebGPU subclass builds the
   * node twin from the same flags.
   */
  protected createLayerMaterial(sc: WaveConfig, material: WaveMaterial): THREE.Material {
    const main = material as unknown as THREE.ShaderMaterial;
    // Coverage needs no normal: skip the two extra shape evaluations per vertex.
    const defines = { ...(main.defines ?? this.waveDefines(sc)) };
    delete defines.VERTEX_NORMAL;
    return new THREE.ShaderMaterial({
      uniforms: main.uniforms,
      defines,
      vertexShader,
      fragmentShader: glassLayerFragmentShader,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
  }

  /** What the layer companion was built against; when this changes, it is rebuilt. */
  protected layerVariantKey(material: WaveMaterial): string {
    const defines = (material as unknown as THREE.ShaderMaterial).defines ?? {};
    return Object.keys(defines).sort().join(",");
  }

  private dropLayerMaterial(wave: Wave): void {
    if (!wave.layerMaterial) return;
    wave.layerMaterial.dispose();
    wave.layerMaterial = undefined;
    wave.layerKey = undefined;
  }

  /**
   * Re-select this wave's shader variant when its config changes shape (theme, twist motion, helix,
   * …). Returns true if the material needs recompiling. The GLSL backend swaps `defines` and the
   * fragment source; the WebGPU subclass rebuilds the node graph, since a TSL variant is a
   * different graph rather than a different define set.
   */
  protected applyWaveVariant(wave: Wave, sc: WaveConfig): boolean {
    const material = wave.material as unknown as THREE.ShaderMaterial;
    let changed = false;
    // Recompile the program when its #define set changes: TWIST_MOTION / DETAIL_OCTAVE / DEPTH_TINT
    // (per wave) and LOOP_MOTION (scene-level). Compare the whole set so any combination is handled.
    const wantDefines = this.waveDefines(sc);
    const curDefines = material.defines ?? {};
    if (Object.keys(wantDefines).sort().join(",") !== Object.keys(curDefines).sort().join(",")) {
      material.defines = wantDefines;
      changed = true;
    }
    // Swap the fragment shader when this wave's theme changes: solid surfaceColor <->
    // wireframe thin-line. Three recompiles the program on needsUpdate.
    const wantFrag = fragmentFor(sc);
    if (material.fragmentShader !== wantFrag) {
      material.fragmentShader = wantFrag;
      changed = true;
    }
    // Glass draws opaque; the other themes blend. Kept in step here so a wave switched to glass
    // LIVE leaves the transparent list too — the constructor alone only covered a fresh renderer.
    // Not a program define, so it needs no recompile.
    material.transparent = sc.theme !== "glass";
    return changed;
  }

  /**
   * Apply config.blendMode to a material. "squared" (the default) is the hero blend:
   * CustomBlending with AddEquation, src = SrcColorFactor, dst = ZeroFactor, so the
   * framebuffer result is fragColor² — the squaring deepens the colours into the vivid
   * hero look (without it the wave reads pastel). "additive"/"normal"/"multiply" are
   * authoring overrides. Multiply uses Three's premultiplied-alpha path; the custom
   * fragment shaders premultiply their output when Three injects PREMULTIPLIED_ALPHA.
   * Returns true if material state changed (caller flags needsUpdate).
   */
  protected applyBlendMode(material: WaveMaterial, mode: BlendMode): boolean {
    // "squared" is the deep hero look. It used to be a framebuffer-squaring CustomBlending
    // (src·src, dst×0) — which REPLACES the destination rather than compositing over it, so any
    // semi-transparent pixel (soft ribbon edges, and the large near-edge-on regions at oblique
    // camera angles) wiped the framebuffer's colour AND alpha, punching dark / see-through holes
    // through the background and through other waves. On a transparent page you never saw it; on
    // an opaque background or with overlapping waves it's the "chunks vanish" artifact.
    //
    // Fix: do the colour-squaring in the shader (uSquared) and composite it with ordinary
    // premultiplied alpha (NormalBlending). Over an opaque body the result is identical (col²);
    // soft edges now blend into what's behind them instead of erasing it.
    const squared = mode === "squared";
    const blending =
      mode === "additive"
        ? THREE.AdditiveBlending
        : mode === "multiply"
          ? THREE.MultiplyBlending
          : THREE.NormalBlending; // "squared" (deep, via uSquared) and "normal" both composite
    // Premultiplied so the squared/multiply colour composites correctly (the shaders premultiply
    // their output under the PREMULTIPLIED_ALPHA define Three injects for this).
    const premultipliedAlpha = mode === "multiply" || squared;
    material.uniforms.uSquared.value = squared ? 1 : 0;
    if (material.blending === blending && material.premultipliedAlpha === premultipliedAlpha) {
      return false;
    }
    material.blending = blending;
    material.premultipliedAlpha = premultipliedAlpha;
    return true;
  }

  private disposeWaves(): void {
    for (const s of this.waves) {
      this.group.remove(s.mesh);
      s.material.dispose();
      s.layerMaterial?.dispose();
      s.geometry.dispose();
      s.palette.dispose();
      if (s.particleField) {
        this.scene.remove(s.particleField.object);
        s.particleField.dispose();
      }
    }
    this.waves = [];
  }

  /**
   * Reconcile the wave pool to `waveCount` WITHOUT tearing everything down:
   * keep existing waves (so the compiled shader program is never deleted and
   * re-compiled — that churn can crash some GPU drivers), add/remove only the
   * delta, and resize each geometry to the current quality.
   */
  private buildWaves(): void {
    const target = Math.max(1, this.config.waves.length);
    while (this.waves.length > target) {
      const s = this.waves.pop();
      if (!s) break;
      this.group.remove(s.mesh);
      s.material.dispose();
      s.layerMaterial?.dispose();
      s.geometry.dispose();
      s.palette.dispose();
      // Also drop this wave's particle field, or its THREE.Points lingers in the scene and sheds stray
      // dust onto later frames — notably the shared thumbnail renderer (preset previews after a
      // particle-heavy preset showed leftover white specks).
      if (s.particleField) {
        this.scene.remove(s.particleField.object);
        s.particleField.dispose();
      }
    }
    while (this.waves.length < target) this.addWave();

    const segments = this.segments;
    this.waves.forEach((s, i) => {
      s.geometry.resize(segments);
      s.mesh.renderOrder = i;
    });
    this.refresh();
  }

  /** Re-read per-frame-independent values from the (mutated) config. */
  refresh(): void {
    this.applyBackground();
    this.applyPost();
    this.applyParticles();
    this.syncInteraction(); // create/dispose the interaction controller as config toggles it
    // Once an external driver (orbit / edit gizmo) owns the camera, don't fight it here; the shell
    // (no orbit) applies the saved camera position/target so it matches the authored view.
    if (!this.isCameraExternallyDriven()) {
      const p = this.config.cameraPosition;
      const tg = this.config.cameraTarget;
      this.camera.position.set(p.x, p.y, p.z);
      this.camera.lookAt(tg.x, tg.y, tg.z);
    }

    this.waves.forEach((wave, i) => {
      const sc = this.config.waves[i] ?? this.config.waves[this.config.waves.length - 1];
      const u = wave.material.uniforms;
      if (this.applyBlendMode(wave.material, sc.blendMode)) wave.material.needsUpdate = true;
      if (this.applyWaveVariant(wave, sc)) wave.material.needsUpdate = true;

      const stops = [...sc.palette].sort((a, b) => a.pos - b.pos);
      const colorCount = Math.max(1, Math.min(stops.length, MAX_COLORS));
      const colors = u.uColors.value as THREE.Vector3[];
      const colorPos = u.uColorPos.value as number[];
      for (let c = 0; c < MAX_COLORS; c++) {
        const stop = stops[Math.min(c, colorCount - 1)] ?? { color: "#ffffff", pos: 0 };
        hexToLinearVec3(stop.color, colors[c]);
        colorPos[c] = stop.pos;
      }
      u.uColorCount.value = colorCount;
      u.uGradType.value =
        sc.gradientType === "radial"
          ? 1
          : sc.gradientType === "conic"
            ? 2
            : sc.gradientType === "mesh"
              ? 3
              : 0;
      u.uGradAngle.value = ((sc.gradientAngle ?? 0) * Math.PI) / 180;
      u.uGradShift.value = sc.gradientShift ?? 0;
      const meshPoints = sc.meshGradientPoints.slice(0, MAX_MESH_POINTS);
      const meshPointPos = u.uMeshPointPos.value as THREE.Vector2[];
      const meshPointColor = u.uMeshPointColor.value as THREE.Vector3[];
      const meshPointInfluence = u.uMeshPointInfluence.value as number[];
      for (let pointIndex = 0; pointIndex < MAX_MESH_POINTS; pointIndex++) {
        const point = meshPoints[pointIndex] ?? meshPoints[meshPoints.length - 1];
        if (!point) continue;
        meshPointPos[pointIndex].set(point.x, point.y);
        hexToLinearVec3(point.color, meshPointColor[pointIndex]);
        meshPointInfluence[pointIndex] = point.influence;
      }
      u.uMeshPointCount.value = meshPoints.length;
      u.uMeshSoftness.value = sc.meshGradientSoftness;
      (u.uPaletteScale.value as THREE.Vector2).set(
        sc.paletteTextureScale?.x ?? 1,
        sc.paletteTextureScale?.y ?? 1,
      );
      (u.uPaletteOffset.value as THREE.Vector2).set(
        sc.paletteTextureOffset?.x ?? 0,
        sc.paletteTextureOffset?.y ?? 0,
      );
      u.uPaletteRotation.value = ((sc.paletteTextureRotation ?? 0) * Math.PI) / 180;
      u.uHueShift.value = sc.hueShift;
      u.uContrast.value = sc.colorContrast;
      u.uSaturation.value = sc.colorSaturation;
      // Wireframe thin-line theme params (used only by lineFragmentShader). uClearColor is the
      // between-line colour = the page background (scene), fed in linear space like the palette.
      u.uLineAmount.value = sc.lineAmount ?? 425;
      u.uLineThickness.value = sc.lineThickness ?? 1;
      u.uLineDerivativePower.value = sc.lineDerivativePower ?? 0.95;
      u.uLineDepthFade.value = sc.lineDepthFade ?? 1;
      u.uLineSharpness.value = sc.lineSharpness ?? 0;
      // One authored field decides both what colour sits between the strands and how much of it
      // shows: absent = the page background, "transparent" or an 8-digit hex = partly or fully clear.
      u.uLineGapOpacity.value = gapAlpha(sc.lineGapColor);
      u.uLineLight.value = sc.lineLight ?? 0;
      // Clear-gap strands must not write DEPTH. They are thin transparent slivers layered many deep,
      // and any two sheets that pass close to coplanar then decide who occludes whom by depth
      // precision — which is arbitrary, differs between backends, and shows up as strands winking in
      // and out along a rim. With the write off they simply composite in draw order, which is the
      // wave order and therefore stable. Opaque gaps keep writing depth exactly as before.
      const clearGaps = sc.theme === "wireframe" && gapAlpha(sc.lineGapColor) < 1;
      const wantDepthWrite = !clearGaps;
      if (wave.material.depthWrite !== wantDepthWrite) wave.material.depthWrite = wantDepthWrite;
      u.uRungAmount.value = sc.rungAmount ?? 0;
      u.uRungThickness.value = sc.rungThickness ?? 1;
      // The between-strand colour. Defaults to the page background — a wireframe wave is then a
      // window onto the page — but an explicit `lineGapColor` makes the ribbon its own BODY: dark
      // gaps with bright strands combed over them, which is what an opaque striped surface looks
      // like, rather than bright paper showing between dark lines.
      hexToLinearVec3(
        gapColorHex(sc.lineGapColor) ?? this.config.background,
        u.uClearColor.value as THREE.Vector3,
      );
      u.uFiberCount.value = sc.fiberCount;
      u.uFiberStrength.value = sc.fiberStrength;
      u.uTexture.value = sc.texture;
      u.uCreaseLight.value = sc.creaseLight;
      u.uCreaseSharpness.value = sc.creaseSharpness;
      u.uCreaseSoftness.value = sc.creaseSoftness;
      u.uSheen.value = sc.sheen ?? 1;
      u.uRoundness.value = sc.roundness ?? 0.35;
      u.uIridescence.value = sc.iridescence ?? 0;
      u.uDepthTint.value = sc.depthTint ?? 0;
      hexToLinearVec3(sc.depthTintColor ?? "#0a2540", u.uDepthTintColor.value as THREE.Vector3);
      u.uEdgeFade.value = sc.edgeFade;
      u.uEdgeFeather.value = sc.edgeFeather ?? 0.1;
      if (sc.theme === "glass") {
        // The page behind a transparent scene — what a glass sample composites over.
        hexToLinearVec3(this.config.background, u.uClearColor.value as THREE.Vector3);
        u.uGlassStrength.value = sc.glassStrength ?? 90;
        u.uGlassChroma.value = sc.glassChroma ?? 0.7;
        u.uGlassFrost.value = sc.glassFrost ?? 0.08;
        u.uGlassSpec.value = sc.glassSpec ?? 1.2;
        u.uGlassVibrancy.value = sc.glassVibrancy ?? 0.05;
        u.uGlassTint.value = sc.glassTint ?? 0.12;
        u.uGlassRimPower.value = sc.glassRimPower ?? 1.2;
        u.uGlassRipple.value = sc.glassRipple ?? 0;
        u.uGlassRippleScale.value = sc.glassRippleScale ?? 0.012;
        // Snap the ripple to a whole number of cycles over loopSeconds, the same convention every
        // other animated frequency here follows — otherwise a seamless loop visibly jumps where the
        // water does not come back to where it started.
        {
          const flow = sc.glassFlow ?? 0.9;
          const loop = this.config.loopSeconds ?? 0;
          u.uGlassFlow.value =
            loop > 0 && flow !== 0
              ? (Math.max(1, Math.round((Math.abs(flow) * loop) / (Math.PI * 2))) * (Math.PI * 2)) /
                loop /
                (flow < 0 ? -1 : 1)
              : flow;
        }
        u.uGlassPath.value = sc.glassPath ?? 0.45;
        u.uGlassDensity.value = sc.glassDensity ?? 1.2;
        u.uGlassRim.value = sc.glassRim ?? 0.5;
        u.uGlassIrid.value = sc.glassIrid ?? 0;
        u.uGlassFilmNm.value = sc.glassFilmNm ?? 380;
        u.uGlassIor.value = sc.glassIor ?? 1.45;
        u.uGlassLayerGain.value = sc.glassLayerGain ?? 0.6;
        u.uGlassFusion.value = sc.glassFusion ?? 0;
        u.uGlassCaustic.value = sc.glassCaustic ?? 0.4;
      }
      // Lights + ambient are scene-level (shared by every wave).
      u.uAmbient.value = this.config.ambient ?? 0.45;
      this.writeLightUniforms(u, this.config.lights ?? []);
      // Noise bands (per-region fiber overrides) — per wave
      const bands = sc.noiseBands ?? [];
      u.uNumNoiseBands.value = Math.min(bands.length, MAX_NOISE_BANDS);
      const bBounds = u.uNoiseBandBounds.value as THREE.Vector4[];
      const bParams = u.uNoiseBandParams.value as THREE.Vector4[];
      const bPara = u.uNoiseBandParaPow.value as number[];
      for (let bi = 0; bi < MAX_NOISE_BANDS; bi++) {
        const band = bands[bi];
        if (band) {
          bBounds[bi].set(band.startX, band.endX, band.startY, band.endY);
          bParams[bi].set(band.feather, band.strength, band.frequency, band.colorAttenuation);
          bPara[bi] = band.parabolaPower;
        }
      }
      // Deformation (absolute per wave)
      u.uSpeed.value = sc.speed;
      u.uSeed.value = sc.seed;
      u.uLoopSeconds.value = this.config.loopSeconds ?? 0; // scene-level; shared by every wave
      u.uDispFreqX.value = sc.displaceFrequency.x;
      u.uDispFreqZ.value = sc.displaceFrequency.y;
      u.uDispAmount.value = sc.displaceAmount;
      u.uDetailFreq.value = sc.detailFrequency ?? 0.04;
      u.uDetailAmount.value = sc.detailAmount ?? 0;
      u.uTwFreqX.value = sc.twistFrequency.x;
      u.uTwFreqY.value = sc.twistFrequency.y;
      u.uTwFreqZ.value = sc.twistFrequency.z;
      u.uTwPowX.value = sc.twistPower.x;
      u.uTwPowY.value = sc.twistPower.y;
      u.uTwPowZ.value = sc.twistPower.z;
      u.uHelixTurns.value = sc.helixTurns ?? 0;
      u.uHelixRadius.value = sc.helixRadius ?? 0;
      u.uHelixRoll.value = sc.helixRoll ?? 0;
      this.syncPathTexture(wave, sc);
      u.uHelixPhase.value = sc.helixPhase ?? 0;
      u.uRadialAmount.value = sc.radialAmount ?? 0;
      u.uRadialArc.value = sc.radialArc ?? 160;
      u.uRadialSpread.value = sc.radialSpread ?? 1;
      u.uRadialRadius.value = sc.radialRadius ?? 40;
      u.uRadialCenter.value = sc.radialCenter ?? 0;
      u.uRadialCone.value = sc.radialCone ?? 0;
      u.uRadialSwirl.value = sc.radialSwirl ?? 0;
      const dis = sc.dissolve;
      u.uDissolveAmount.value = dis?.amount ?? 0;
      u.uDissolveBand.value = dis?.band ?? 0.35;
      u.uDissolveScale.value = dis?.scale ?? 90;
      u.uDissolveBlocky.value = dis?.blocky ?? 0.6;
      u.uDissolveAxis.value = DISSOLVE_AXIS_INDEX[dis?.axis ?? "length"] ?? 0;
      u.uDissolveReverse.value = dis?.reverse ? 1 : 0;
      u.uDissolveDust.value = dis?.dust ?? 1;
      // Mesh transform — each wave's ABSOLUTE scale / rotation / position, applied via
      // modelMatrix using THREE's Euler XYZ order so the on-screen orientation matches the
      // authored view.
      wave.mesh.scale.set(sc.scale.x, sc.scale.y, sc.scale.z);
      wave.mesh.rotation.set(
        THREE.MathUtils.degToRad(sc.rotation.x),
        THREE.MathUtils.degToRad(sc.rotation.y),
        THREE.MathUtils.degToRad(sc.rotation.z),
      );
      wave.mesh.position.set(sc.position.x, sc.position.y, sc.position.z);
      u.uOpacity.value = sc.opacity;
    });

    // Static pointer-field params. The falloff radius and ribbon-flow footprint stretch are SHARED
    // (scene-level); the hover amplitudes and ripple amplitude are PER WAVE. The dynamic pointer state
    // (position/velocity/presence/ripple envelopes) is pushed each frame in applyPointerField().
    const sharedRadius = (this.config.interaction?.radius ?? 0.3) * 2; // radius = fraction of viewport H
    const sharedFlow = this.config.interaction?.ribbonFlow ?? 0.8; // on by default; 0 = plain circle
    this.waves.forEach((wave, i) => {
      const sc = this.config.waves[i] ?? this.config.waves[this.config.waves.length - 1];
      if (!wavePointerFxActive(this.config, sc)) return;
      const u = wave.material.uniforms;
      const h = sc.interaction?.hover;
      u.uPointerRadius.value = sharedRadius;
      u.uPointerAgitate.value = h?.agitate ?? 0;
      u.uPointerPush.value = h?.push ?? 0;
      u.uPointerWake.value = h?.wake ?? 0;
      u.uPointerThin.value = h?.thin ?? 0;
      u.uPointerHue.value = h?.hueShift ?? 0;
      u.uPointerLighten.value = h?.lighten ?? 0;
      u.uPointerRipple.value = sc.interaction?.press?.ripple ?? 0;
      u.uShapeFlow.value = sharedFlow;
    });

    this.updatePaletteTextures();
    this.syncVideoPlayback();

    // Whole-wave mirror (world-space flip ≈ screen flip for the near-frontal camera).
    this.group.scale.set(this.config.mirrorH ? -1 : 1, this.config.mirrorV ? -1 : 1, 1);

    this.onAfterRefresh();
    if (!this.running) this.renderOnce();
  }

  /** Point every wave's palette sampler at its own WavePalette texture (each rebuilt only
   *  when that wave's palette actually changes — see WavePalette.apply). */
  private updatePaletteTextures(): void {
    this.waves.forEach((wave, i) => {
      const sc = this.config.waves[i] ?? this.config.waves[this.config.waves.length - 1];
      wave.palette.apply(sc, wave.material.uniforms);
    });
  }

  /** Dev: 0 = normal, 1 = visualise the crease value, 2 = visualise derivative normal. */
  setDebug(v: number): void {
    for (const s of this.waves) s.material.uniforms.uDebug.value = v;
    this.renderOnce();
  }

  /** Rebuild geometry + waves (call when waveCount or quality changes). */
  rebuild(): void {
    this.buildWaves();
  }

  private applyBackground(): void {
    if (this.config.transparentBackground) {
      this.scene.background = null;
      this.renderer.setClearColor(0x000000, 0);
      this.onBackgroundChanged();
      return;
    }

    const matte = new THREE.Color(this.config.background);
    this.renderer.setClearColor(matte, 1);
    if (this.config.backgroundMode === "color") {
      this.applyColorBackground(matte);
      this.onBackgroundChanged();
      return;
    }
    // Live video is redrawn every frame, so cap its staging canvas near 1080p. Still images
    // and procedural maps retain the full 4K-capable background texture path.
    const { width, height } = this.backgroundCanvasSize(
      this.config.backgroundVideoUrl ? 2048 : 4096,
    );
    if (this.config.backgroundMode === "gradient") this.applyGradientBackground(width, height);
    else this.applyImageBackground(matte, width, height);
    this.onBackgroundChanged();
  }

  /**
   * Build a wave's particle field. The GLSL backend returns a `THREE.Points` field; the TSL backend
   * returns an instanced-sprite one wired to this wave's own uniform registry.
   */
  protected createParticleField(
    _wave: Wave,
    _sc: WaveConfig,
    onReady: () => void,
  ): WaveParticleField {
    return new ParticleField(onReady);
  }

  /**
   * Largest texture edge the backend will accept, used to cap the background canvas. WebGL reports
   * it on `capabilities`; WebGPU has no such object, so the subclass reads the device limit.
   */
  protected maxTextureSize(): number {
    return this.renderer.capabilities.maxTextureSize;
  }

  /**
   * Called whenever the scene background changes. A no-op on WebGL, where `EffectComposer`'s
   * RenderPass reads the scene afresh each frame; the WebGPU subclass rebuilds its post chain,
   * because a `pass()` node captures the background state at the point its render context is built.
   */
  protected onBackgroundChanged(): void {}

  private applyColorBackground(matte: THREE.Color): void {
    this.clearBackgroundVideo();
    this.backgroundTexture?.dispose();
    this.backgroundTexture = undefined;
    this.backgroundSig = "";
    this.scene.background = matte;
  }

  private applyGradientBackground(width: number, height: number): void {
    this.clearBackgroundVideo();
    const gradType = this.config.backgroundGradientType;
    if (gradType === "mesh") {
      const pts = this.config.backgroundMeshPoints ?? [];
      const softness = this.config.backgroundMeshSoftness ?? 0.62;
      const ptSig = pts
        .map((p) => `${p.color}@${p.x.toFixed(3)},${p.y.toFixed(3)},${p.influence.toFixed(3)}`)
        .join(",");
      const sig = ["mesh", softness.toFixed(3), ptSig, width, height].join("|");
      if (sig !== this.backgroundSig || !this.backgroundTexture) {
        const canvas = buildBackgroundMeshCanvas(pts, softness, width, height);
        this.backgroundTexture?.dispose();
        this.backgroundTexture = canvasToTexture(canvas);
        this.backgroundSig = sig;
      }
      this.scene.background = this.backgroundTexture;
      return;
    }
    const source = this.config.backgroundGradientSource ?? "stops";
    const def = PALETTE_MAPS[source];
    const stops =
      source !== "stops" && def?.kind === "gradient" && def.stops
        ? def.stops
        : this.config.backgroundPalette;
    const stopSig = stops.map((stop) => `${stop.color}@${stop.pos.toFixed(3)}`).join(",");
    const sig = [
      "gradient",
      source,
      gradType,
      this.config.backgroundGradientAngle,
      stopSig,
      width,
      height,
    ].join("|");
    if (sig !== this.backgroundSig || !this.backgroundTexture) {
      const canvas = buildBackgroundGradientCanvas({
        stops,
        type: gradType,
        angle: this.config.backgroundGradientAngle,
        width,
        height,
      });
      this.backgroundTexture?.dispose();
      this.backgroundTexture = canvasToTexture(canvas);
      this.backgroundSig = sig;
    }
    this.scene.background = this.backgroundTexture;
  }

  /** Image mode: a live video, a user-loaded image, or a built-in map. `matte` shows while an
   *  async source is still loading. */
  private applyImageBackground(matte: THREE.Color, width: number, height: number): void {
    const fit = this.config.backgroundImageFit ?? "cover";
    const zoom = this.config.backgroundImageZoom ?? 1;
    const position = this.config.backgroundImagePosition ?? { x: 0, y: 0 };
    const videoUrl = this.config.backgroundVideoUrl;
    const customUrl = this.config.backgroundImageUrl;
    let source: CanvasImageSource;
    let sourceWidth: number;
    let sourceHeight: number;
    let sourceSig: string;
    if (videoUrl) {
      this.ensureBackgroundVideo(videoUrl);
      if (!this.backgroundVideo || this.backgroundVideo.readyState < 2) {
        this.scene.background = matte;
        return;
      }
      source = this.backgroundVideo;
      sourceWidth = this.backgroundVideo.videoWidth;
      sourceHeight = this.backgroundVideo.videoHeight;
      sourceSig = `video|${videoUrl}`;
    } else if (customUrl) {
      this.clearBackgroundVideo();
      if (
        !this.backgroundImage ||
        this.backgroundImageUrl !== customUrl ||
        !this.backgroundImage.complete
      ) {
        this.loadBackgroundImage(customUrl);
        this.scene.background = matte;
        return;
      }
      source = this.backgroundImage;
      sourceWidth = this.backgroundImage.naturalWidth;
      sourceHeight = this.backgroundImage.naturalHeight;
      sourceSig = `custom|${customUrl}`;
    } else {
      this.clearBackgroundVideo();
      const imageSource = this.config.backgroundImageSource ?? "vaporwave";
      const canvas =
        imageSource === "hero"
          ? buildHeroPaletteCanvas()
          : PALETTE_MAPS[imageSource]?.kind === "image"
            ? paletteMapCanvas(PALETTE_MAPS[imageSource], Math.max(width, height))
            : null;
      if (!canvas) {
        this.scene.background = matte;
        return;
      }
      source = canvas;
      sourceWidth = canvas.width;
      sourceHeight = canvas.height;
      sourceSig = `map|${imageSource}`;
    }

    const sig = [
      "image",
      sourceSig,
      fit,
      zoom,
      position.x,
      position.y,
      this.config.background,
      width,
      height,
    ].join("|");
    if (sig !== this.backgroundSig || !this.backgroundTexture) {
      const canvas = buildBackgroundImageCanvas(
        source,
        sourceWidth,
        sourceHeight,
        width,
        height,
        fit,
        this.config.background,
        zoom,
        position.x,
        position.y,
      );
      this.backgroundTexture?.dispose();
      this.backgroundTexture = canvasToTexture(canvas);
      this.backgroundSig = sig;
      this.backgroundVideoCanvas = videoUrl ? canvas : undefined;
    }
    this.scene.background = this.backgroundTexture;
  }

  private backgroundCanvasSize(maxRequestedEdge = 4096): { width: number; height: number } {
    const rawWidth = this.outputSize?.width ?? Math.max(1, this.container.clientWidth);
    const rawHeight = this.outputSize?.height ?? Math.max(1, this.container.clientHeight);
    const maxEdge = Math.min(maxRequestedEdge, this.maxTextureSize());
    const scale = Math.min(1, maxEdge / Math.max(rawWidth, rawHeight));
    return {
      width: Math.max(1, Math.round(rawWidth * scale)),
      height: Math.max(1, Math.round(rawHeight * scale)),
    };
  }

  private loadBackgroundImage(url: string): void {
    if (this.backgroundImageUrl === url || this.failedBackgroundImageUrl === url) return;
    this.backgroundImageUrl = url;
    this.backgroundImage = undefined;
    const image = new Image();
    image.decoding = "async";
    if (!url.startsWith("data:") && !url.startsWith("blob:")) image.crossOrigin = "anonymous";
    image.addEventListener(
      "load",
      () => {
        if (this.config.backgroundImageUrl !== url) return;
        this.backgroundImage = image;
        this.failedBackgroundImageUrl = "";
        this.backgroundSig = "";
        this.applyBackground();
        if (!this.running) this.renderOnce();
      },
      { once: true },
    );
    image.addEventListener(
      "error",
      () => {
        if (this.config.backgroundImageUrl !== url) return;
        this.failedBackgroundImageUrl = url;
        this.backgroundSig = "";
        this.applyBackground();
        if (!this.running) this.renderOnce();
      },
      { once: true },
    );
    image.src = url;
  }

  private ensureBackgroundVideo(url: string): void {
    if (this.backgroundVideoUrl === url || this.failedBackgroundVideoUrl === url) return;
    this.clearBackgroundVideo();
    this.backgroundVideoUrl = url;
    const video = this.createLoopingVideo(url);
    video.addEventListener(
      "loadeddata",
      () => {
        if (this.config.backgroundVideoUrl !== url) return;
        this.backgroundVideo = video;
        this.failedBackgroundVideoUrl = "";
        this.backgroundSig = "";
        this.applyBackground();
        this.syncVideoPlayback();
        if (!this.running) this.renderOnce();
      },
      { once: true },
    );
    video.addEventListener(
      "error",
      () => {
        if (this.config.backgroundVideoUrl !== url) return;
        this.failedBackgroundVideoUrl = url;
        this.backgroundSig = "";
        this.applyBackground();
        if (!this.running) this.renderOnce();
      },
      { once: true },
    );
    this.backgroundVideo = video;
    video.load();
  }

  private clearBackgroundVideo(): void {
    if (this.backgroundVideo) {
      this.backgroundVideo.pause();
      this.backgroundVideo.removeAttribute("src");
      this.backgroundVideo.load();
    }
    this.backgroundVideo = undefined;
    this.backgroundVideoUrl = "";
    this.failedBackgroundVideoUrl = "";
    this.backgroundVideoCanvas = undefined;
  }

  private createLoopingVideo(url: string): HTMLVideoElement {
    const video = document.createElement("video");
    video.muted = true;
    video.defaultMuted = true;
    video.loop = true;
    video.playsInline = true;
    video.preload = "auto";
    if (!url.startsWith("data:") && !url.startsWith("blob:")) video.crossOrigin = "anonymous";
    video.src = url;
    return video;
  }

  private syncVideoPlayback(): void {
    const backgroundActive =
      this.running &&
      !this.config.transparentBackground &&
      this.config.backgroundMode === "image" &&
      !!this.config.backgroundVideoUrl;
    if (this.backgroundVideo) {
      if (backgroundActive) void this.backgroundVideo.play().catch(() => {});
      else this.backgroundVideo.pause();
    }
    // Palette videos are per wave.
    this.waves.forEach((wave, i) => {
      const sc = this.config.waves[i] ?? this.config.waves[this.config.waves.length - 1];
      wave.palette.syncPlayback(sc, this.running);
    });
  }

  private updateBackgroundVideoFrame(): void {
    const video = this.backgroundVideo;
    const canvas = this.backgroundVideoCanvas;
    if (!video || !canvas || video.readyState < 2 || !this.backgroundTexture) return;
    const position = this.config.backgroundImagePosition ?? { x: 0, y: 0 };
    drawBackgroundMediaFrame(
      canvas,
      video,
      video.videoWidth,
      video.videoHeight,
      this.config.backgroundImageFit ?? "cover",
      this.config.background,
      this.config.backgroundImageZoom ?? 1,
      position.x,
      position.y,
    );
    this.backgroundTexture.needsUpdate = true;
  }

  private applyPost(): void {
    const u = this.postPass.uniforms;
    u.uBlurAmount.value = this.config.blur;
    u.uGrainAmount.value = this.config.grain;
    u.uBlurSamples.value = Math.round(this.config.blurSamples ?? 6);
    this.applyBloom();
    this.applyInnerLight();
    this.applyHalftone();
    this.applyHeatmap();
    this.applyHalftoneCmyk();
    this.applyPaperTexture();
    this.applyDither();
  }

  /** Insert / tune / remove the bloom pass. strength 0 removes it from the composer entirely, so
   *  cost and pixels are identical to bloom-off; the pass (and its mip-chain render targets) is
   *  created lazily the first time bloom is enabled and disposed when turned back off. It sits
   *  right after the scene RenderPass so it blooms the wave before the grain/blur pass. */
  private applyBloom(): void {
    const strength = this.config.bloomStrength ?? 0;
    if (strength > 0) {
      if (!this.bloomPass) {
        const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
        this.bloomPass = new UnrealBloomPass(
          size,
          strength,
          this.config.bloomRadius ?? 0.4,
          this.config.bloomThreshold ?? 0.85,
        );
        this.composer.insertPass(this.bloomPass, 1); // after RenderPass, before postPass/OutputPass
      }
      this.bloomPass.strength = strength;
      this.bloomPass.radius = this.config.bloomRadius ?? 0.4;
      this.bloomPass.threshold = this.config.bloomThreshold ?? 0.85;
    } else if (this.bloomPass) {
      this.composer.removePass(this.bloomPass);
      this.bloomPass.dispose();
      this.bloomPass = undefined;
    }
  }

  /** Insert / tune / remove the dithering pass — a self-contained "layered" post shader (an ordered
   *  Bayer dither, in the spirit of paper-design/shaders). Like bloom, dither 0 removes the pass
   *  entirely so cost and pixels match dither-off, and it's created lazily on first enable. It is
   *  appended AFTER OutputPass so it runs last and quantizes display-space colour (tone-mapped +
   *  sRGB) — dithering the linear composer buffer would crush the steps in the shadows. */
  private applyDither(): void {
    const strength = this.config.dither ?? 0;
    if (strength > 0) {
      if (!this.ditherPass) {
        this.ditherPass = new ShaderPass({
          uniforms: {
            tDiffuse: { value: null },
            uResolution: { value: this.renderer.getDrawingBufferSize(new THREE.Vector2()) },
            uDitherStrength: { value: strength },
            uDitherScale: { value: this.config.ditherScale ?? 2 },
            uDitherSteps: { value: this.config.ditherSteps ?? 4 },
          },
          vertexShader: postVertexShader,
          fragmentShader: ditherFragmentShader,
        });
        this.composer.addPass(this.ditherPass); // last pass → renders the dithered image to screen
      }
      const u = this.ditherPass.uniforms;
      u.uDitherStrength.value = strength;
      u.uDitherScale.value = Math.max(1, this.config.ditherScale ?? 2);
      u.uDitherSteps.value = Math.max(2, Math.round(this.config.ditherSteps ?? 4));
    } else if (this.ditherPass) {
      this.composer.removePass(this.ditherPass);
      this.ditherPass.dispose();
      this.ditherPass = undefined;
    }
  }

  /** Insert / tune / remove the innerLight pass — volumetric light streaks scattered from the bright
   *  wave toward a light point (innerLightX/Y in UV). Scene zone (index 1) so it scatters the raw wave
   *  like bloom. innerLight 0 removes the pass entirely; created lazily on first enable. */
  private applyInnerLight(): void {
    const strength = this.config.innerLight ?? 0;
    if (strength > 0) {
      const cx = this.config.innerLightX ?? 0.5;
      const cy = this.config.innerLightY ?? 0.15;
      if (!this.innerLightPass) {
        this.innerLightPass = new ShaderPass({
          uniforms: {
            tDiffuse: { value: null },
            uInnerLight: { value: strength },
            uInnerLightDensity: { value: this.config.innerLightDensity ?? 0.5 },
            uInnerLightDecay: { value: this.config.innerLightDecay ?? 0.95 },
            uInnerLightCenter: { value: new THREE.Vector2(cx, cy) },
          },
          vertexShader: postVertexShader,
          fragmentShader: innerLightFragmentShader,
        });
        this.composer.insertPass(this.innerLightPass, 1); // scene zone: scatter the raw wave
      }
      const u = this.innerLightPass.uniforms;
      u.uInnerLight.value = strength;
      u.uInnerLightDensity.value = this.config.innerLightDensity ?? 0.5;
      u.uInnerLightDecay.value = this.config.innerLightDecay ?? 0.95;
      (u.uInnerLightCenter.value as THREE.Vector2).set(cx, cy);
    } else if (this.innerLightPass) {
      this.composer.removePass(this.innerLightPass);
      this.innerLightPass.dispose();
      this.innerLightPass = undefined;
    }
  }

  /** Insert / tune / remove the halftone pass — a rotated dot screen (dot size scales with local
   *  brightness) over the finished image. halftone 0 removes the pass; created lazily on enable. */
  private applyHalftone(): void {
    const strength = this.config.halftone ?? 0;
    if (strength > 0) {
      if (!this.halftonePass) {
        this.halftonePass = new ShaderPass({
          uniforms: {
            tDiffuse: { value: null },
            uResolution: { value: this.renderer.getDrawingBufferSize(new THREE.Vector2()) },
            uHalftone: { value: strength },
            uHalftoneCell: { value: this.config.halftoneCell ?? 6 },
            uHalftoneAngle: { value: this.config.halftoneAngle ?? 0.4 },
          },
          vertexShader: postVertexShader,
          fragmentShader: halftoneFragmentShader,
        });
        this.composer.addPass(this.halftonePass); // finish zone: display-space stylization
      }
      const u = this.halftonePass.uniforms;
      u.uHalftone.value = strength;
      u.uHalftoneCell.value = Math.max(2, this.config.halftoneCell ?? 6);
      u.uHalftoneAngle.value = this.config.halftoneAngle ?? 0.4;
    } else if (this.halftonePass) {
      this.composer.removePass(this.halftonePass);
      this.halftonePass.dispose();
      this.halftonePass = undefined;
    }
  }

  /** Heatmap: recolour the final image by luminance → thermal palette. Finish zone. */
  private applyHeatmap(): void {
    const strength = this.config.heatmap ?? 0;
    if (strength > 0) {
      if (!this.heatmapPass) {
        this.heatmapPass = new ShaderPass({
          uniforms: { tDiffuse: { value: null }, uHeatmap: { value: strength } },
          vertexShader: postVertexShader,
          fragmentShader: heatmapFragmentShader,
        });
        this.composer.addPass(this.heatmapPass);
      }
      this.heatmapPass.uniforms.uHeatmap.value = strength;
    } else if (this.heatmapPass) {
      this.composer.removePass(this.heatmapPass);
      this.heatmapPass.dispose();
      this.heatmapPass = undefined;
    }
  }

  /** Paper texture: fibrous substrate shading multiplied over the image. Finish zone. */
  private applyPaperTexture(): void {
    const strength = this.config.paperTexture ?? 0;
    if (strength > 0) {
      if (!this.paperTexturePass) {
        this.paperTexturePass = new ShaderPass({
          uniforms: {
            tDiffuse: { value: null },
            uPaper: { value: strength },
            uPaperScale: { value: this.config.paperTextureScale ?? 2 },
          },
          vertexShader: postVertexShader,
          fragmentShader: paperTextureFragmentShader,
        });
        this.composer.addPass(this.paperTexturePass);
      }
      const u = this.paperTexturePass.uniforms;
      u.uPaper.value = strength;
      u.uPaperScale.value = Math.max(0.5, this.config.paperTextureScale ?? 2);
    } else if (this.paperTexturePass) {
      this.composer.removePass(this.paperTexturePass);
      this.paperTexturePass.dispose();
      this.paperTexturePass = undefined;
    }
  }

  /** CMYK halftone: four rotated dot screens (cyan/magenta/yellow/black). Finish zone. */
  private applyHalftoneCmyk(): void {
    const strength = this.config.halftoneCmyk ?? 0;
    if (strength > 0) {
      if (!this.halftoneCmykPass) {
        this.halftoneCmykPass = new ShaderPass({
          uniforms: {
            tDiffuse: { value: null },
            uHalftoneCmyk: { value: strength },
            uHalftoneCmykCell: { value: this.config.halftoneCmykCell ?? 6 },
          },
          vertexShader: postVertexShader,
          fragmentShader: halftoneCmykFragmentShader,
        });
        this.composer.addPass(this.halftoneCmykPass);
      }
      const u = this.halftoneCmykPass.uniforms;
      u.uHalftoneCmyk.value = strength;
      u.uHalftoneCmykCell.value = Math.max(2, this.config.halftoneCmykCell ?? 6);
    } else if (this.halftoneCmykPass) {
      this.composer.removePass(this.halftoneCmykPass);
      this.halftoneCmykPass.dispose();
      this.halftoneCmykPass = undefined;
    }
  }

  /** Coalesce observer-driven resizes to one per frame, and drop any that don't move a device pixel.
   *
   *  resize() is expensive — composer.setSize reallocates every pass's render target, and
   *  applyBackground() rebuilds a container-sized canvas + texture for gradient/image backgrounds.
   *  The old 1:1 `observe → resize()` paid that for observations that changed nothing: the observer
   *  reports fractional content-box sizes, so sub-pixel layout shifts (and anything that rounds to
   *  the same backing buffer) triggered a full reallocation, as did every observation while an
   *  export frame is pinned and the container is not what drives the buffer at all.
   *
   *  Genuine per-frame changes — a mobile URL bar collapsing animates the container height — still
   *  resize every frame. That work is necessary; the canvas would otherwise stretch. What is
   *  removed is the redundant work, not the real work.
   *
   *  Only this path is throttled. `resize()` itself stays synchronous and unconditional — context
   *  restore and setOutputSize must re-apply immediately, and on a fresh GPU context the metrics
   *  are unchanged but the resources are not. */
  private onResize = (): void => {
    if (this.resizeRaf) return;
    this.resizeRaf = requestAnimationFrame(() => {
      this.resizeRaf = 0;
      const next = this.viewportMetrics();
      const last = this.lastResize;
      if (last && next.w === last.w && next.h === last.h && next.dpr === last.dpr) return;
      this.resize();
    });
  };

  /** Re-arm the DPR watch and re-render at the new device-pixel ratio.
   *
   *  ResizeObserver watches the CSS box only, so browser zoom or dragging the window to a monitor
   *  with a different DPR changes devicePixelRatio without changing the box — the backing buffer
   *  stayed at the old resolution and the wave went soft until something else forced a resize. */
  private onDprChange = (): void => {
    this.watchDpr();
    this.resize();
  };

  /** A `(resolution: Xdppx)` query only fires when we LEAVE the current ratio, so it is re-armed at
   *  the new one on every change. */
  private watchDpr(): void {
    this.dprQuery?.removeEventListener("change", this.onDprChange);
    this.dprQuery = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    this.dprQuery.addEventListener("change", this.onDprChange);
  }

  /** The backing-buffer metrics resize() will apply: the export frame when one is pinned, else the
   *  container box at the (clamped) device-pixel ratio. */
  private viewportMetrics(): { w: number; h: number; dpr: number } {
    return {
      w: this.outputSize?.width ?? Math.max(1, this.container.clientWidth),
      h: this.outputSize?.height ?? Math.max(1, this.container.clientHeight),
      dpr: this.outputSize ? 1 : Math.min(window.devicePixelRatio || 1, this.config.dprMax),
    };
  }

  private onContextLost = (e: Event): void => {
    e.preventDefault(); // tell the browser we'll recover → no "Aw, Snap" crash
    cancelAnimationFrame(this.rafId);
    this.running = false;
  };

  private onContextRestored = (): void => {
    // old GPU resources are invalid on a fresh context — disposeWaves drops each wave's palette AND
    // its particle Points, so refresh() (via buildWaves → applyParticles) rebuilds them fresh.
    this.disposeWaves();
    this.backgroundTexture?.dispose();
    this.backgroundTexture = undefined;
    this.backgroundSig = "";
    this.buildWaves();
    this.resize();
    this.updateRunning();
  };

  resize(): void {
    const { w, h, dpr } = this.viewportMetrics();
    this.lastResize = { w, h, dpr }; // what onResize compares against to skip no-op observations
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h, !this.outputSize);
    if (this.outputSize) {
      // setSize(..., false) preserves the exact backing buffer without writing fixed CSS
      // pixel dimensions. Keep the canvas stretched to the visible aspect-ratio frame.
      this.renderer.domElement.style.width = "100%";
      this.renderer.domElement.style.height = "100%";
    }
    this.resizePost(w, h, dpr);
    const dw = w * dpr;
    const dh = h * dpr;
    (this.postPass.uniforms.uResolution.value as THREE.Vector2).set(dw, dh);
    if (this.ditherPass) (this.ditherPass.uniforms.uResolution.value as THREE.Vector2).set(dw, dh);
    if (this.halftonePass)
      (this.halftonePass.uniforms.uResolution.value as THREE.Vector2).set(dw, dh);
    for (const s of this.waves) {
      (s.material.uniforms.uResolution.value as THREE.Vector2).set(dw, dh);
    }
    // The responsive ortho framing: the frustum = the canvas in DEVICE pixels (1 world unit =
    // 1px at zoom 1). Combined with the ×10 mesh scale, the wave overflows the frame.
    this.camera.left = -dw / 2;
    this.camera.right = dw / 2;
    this.camera.top = dh / 2;
    this.camera.bottom = -dh / 2;
    this.applyZoom(); // responsive ortho zoom (maps FRAME_W world units onto the canvas)
    this.applyBackground();
    this.onAfterResize();
    if (!this.running) this.renderOnce();
  }

  /** Set an exact output buffer while CSS scales the canvas into the on-screen export frame. */
  setOutputSize(width: number, height: number): void {
    this.outputSize = {
      width: THREE.MathUtils.clamp(Math.round(width), 64, 8192),
      height: THREE.MathUtils.clamp(Math.round(height), 64, 8192),
    };
    this.resize();
  }

  start(): void {
    this.started = true;
    this.updateRunning();
  }

  stop(): void {
    this.started = false;
    this.updateRunning();
  }

  private onMotionChange = (e: MediaQueryListEvent): void => {
    this.reducedMotion = this.respectReducedMotion && e.matches;
    this.updateRunning();
  };

  private onVisibilityChange = (): void => {
    this.pageVisible = document.visibilityState === "visible";
    this.updateRunning();
  };

  private updateRunning(): void {
    const shouldAnimate =
      this.started &&
      this.visible &&
      this.pageVisible &&
      !this.config.paused &&
      !this.reducedMotion;

    if (shouldAnimate && !this.running) {
      this.running = true;
      // Reset the delta baseline (as Clock.start() + a discarded getDelta() used to) so the first
      // frame advances by ~one frame, not by the whole idle/pause gap that elapsed while stopped.
      this.timer.update();
      this.rafId = requestAnimationFrame(this.loop);
    } else if (!shouldAnimate && this.running) {
      this.running = false;
      cancelAnimationFrame(this.rafId);
    }
    // When not animating (paused / reduced-motion / static export) show the FULL frame, not a
    // frozen mid-ease, by forcing introTimeRamp = 1.
    if (!this.running) {
      this.introTimeRamp = 1;
      this.interaction?.settle(); // collapse pointer/input to rest before the one settled frame
      this.renderOnce();
    }
    this.syncVideoPlayback();
  }

  private loop = (): void => {
    if (!this.running) return;
    this.timer.update();
    const dt = Math.min(this.timer.getDelta(), MAX_FRAME_SECONDS);
    this.time += dt;
    this.interaction?.update(dt); // advance smoothed input by the SAME delta (no time-model change)
    if (this.introTimeRamp < 1) this.introTimeRamp = Math.min(1, this.introTimeRamp + 0.016); // ~1s to full at 60fps
    this.renderOnce();
    this.rafId = requestAnimationFrame(this.loop);
  };

  /** Advance the per-frame time uniforms (geometry itself is static). Time model:
   *  time = elapsed·introTimeRamp + timeOffset — the ramp eases the animation in on load. */
  private updateTime(): void {
    // Skip the ease-in when asked: a fresh renderer (first load, or the studio's HMR hot-swap)
    // starts introTimeRamp at 0, and replaying the ramp on every save reads as a "speed up" when
    // you tab back. The studio passes skipIntroRamp in dev; prod builds + the embed keep the ease-in.
    const ramp = this.config.introRamp === false || this.skipIntroRamp ? 1 : this.introTimeRamp;
    const t = this.time * ramp + (this.config.timeOffset ?? 0) + this.interactionTimeOffset;
    // Indexed loop (no per-frame closure) — this runs every frame.
    for (let i = 0; i < this.waves.length; i++) {
      const u = this.waves[i].material.uniforms;
      u.uTime.value = t;
      // Palette drift: flow the colour along the ribbon independently of the geometry by drifting
      // uPaletteOffset over time. Only touch it when nonzero, so refresh()'s static base offset —
      // and every drift-off preset — is left byte-for-byte unchanged.
      const sc = this.config.waves[i] ?? this.config.waves[this.config.waves.length - 1];
      const dx = sc.paletteDriftX ?? 0;
      const dy = sc.paletteDriftY ?? 0;
      if (dx !== 0 || dy !== 0) {
        const base = sc.paletteTextureOffset;
        (u.uPaletteOffset.value as THREE.Vector2).set(base.x + dx * t, base.y + dy * t);
      }
    }
    this.postPass.uniforms.uTime.value = t;
    // same t as the waves → scrub / loop / pause stay in sync
    for (const w of this.waves) w.particleField?.setTime(t);
  }

  /** Draw the composed frame. WebGL runs the EffectComposer; WebGPU runs a node post chain. */
  protected renderComposed(): void {
    this.renderGlassPasses();
    this.composer.render();
  }

  /** Capture what sits BEHIND the glass waves, so they have something to bend.
   *
   *  Glass is drawn opaque and fakes its see-through by sampling this texture, which is why
   *  overlapping sheets need no sorting. The pass is skipped entirely when no wave asks for it, so
   *  a scene without glass renders exactly as before.
   *
   *  The texture MUST be unbound while we render into it: binding a target as a texture while it is
   *  the render target is a framebuffer feedback loop, and the frame is undefined. */
  /** The world axis from a surface toward the camera. Constant under an orthographic projection,
   *  which is exactly why it is a uniform rather than something the shader derives per fragment.
   *  The camera's right and up go with it: a light's `spread` measures distance on the screen
   *  plane, and these two axes are that plane. */
  private pushViewAxis(): void {
    // getWorldDirection() refreshed matrixWorld, so its columns are current.
    const fwd = this.camera.getWorldDirection(this.viewAxisTmp).multiplyScalar(-1);
    const right = this.viewRightTmp.setFromMatrixColumn(this.camera.matrixWorld, 0).normalize();
    const up = this.viewUpTmp.setFromMatrixColumn(this.camera.matrixWorld, 1).normalize();
    for (const w of this.waves) {
      (w.material.uniforms.uViewAxis.value as THREE.Vector3).copy(fwd);
      (w.material.uniforms.uViewRight.value as THREE.Vector3).copy(right);
      (w.material.uniforms.uViewUp.value as THREE.Vector3).copy(up);
    }
  }

  private viewAxisTmp = new THREE.Vector3();
  private viewRightTmp = new THREE.Vector3();
  private viewUpTmp = new THREE.Vector3();
  private empty?: THREE.DataTexture;
  private backdropClear = new THREE.Color();
  private prevClear = new THREE.Color();
  private depthTmp = new THREE.Vector3();
  private sizeTmp = new THREE.Vector2();

  /** Pin a capture's sampling so both backends read it the same way. Left to their defaults the
   *  two disagree about filtering and edge behaviour, and a glass sheet samples FAR from the
   *  fragment — one offset per channel — so the disagreement shows up as a red/blue bias with green
   *  untouched, which looks like a dispersion bug and is not one. */
  private pinSampling(t: THREE.WebGLRenderTarget): THREE.WebGLRenderTarget {
    t.texture.minFilter = THREE.LinearFilter;
    t.texture.magFilter = THREE.LinearFilter;
    t.texture.wrapS = THREE.ClampToEdgeWrapping;
    t.texture.wrapT = THREE.ClampToEdgeWrapping;
    t.texture.generateMipmaps = false;
    return t;
  }

  /** A 1x1 transparent texture, used wherever a sampler must be BOUND but must contribute nothing. */
  private emptyTexture(): THREE.DataTexture {
    if (!this.empty) {
      this.empty = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1);
      this.empty.needsUpdate = true;
    }
    return this.empty;
  }

  protected renderGlassPasses(): void {
    this.pushViewAxis();
    const glassIdx: number[] = [];
    for (let i = 0; i < this.waves.length; i++) {
      const sc = this.config.waves[i] ?? this.config.waves[this.config.waves.length - 1];
      if (sc?.theme === "glass") glassIdx.push(i);
    }
    if (glassIdx.length === 0) {
      if (this.backdropTarget)
        for (const w of this.waves) w.material.uniforms.uBackdrop.value = null;
      for (const w of this.waves) this.dropLayerMaterial(w);
      return;
    }

    // What stays OUT of the backdrop: the glass itself, and any wave in front of a glass sheet — a
    // sheet must not refract what sits on top of it. "In front" is depth toward the camera, with
    // array order breaking ties: the studio stacks equal-depth waves by array order, and a wave
    // moved behind the sheet on z has to stay visible THROUGH it rather than vanish (the opaque
    // sheet depth-occludes it, so the backdrop is the only place it can show).
    this.scene.updateMatrixWorld();
    const axis = this.viewAxisTmp; // toward the camera, from pushViewAxis()
    const depthOf = (i: number) => this.waves[i].mesh.getWorldPosition(this.depthTmp).dot(axis);
    const glassDepth = glassIdx.map(depthOf);
    const excluded: THREE.Mesh[] = [];
    for (let i = 0; i < this.waves.length; i++) {
      const d = depthOf(i);
      const inFront = glassIdx.some((g, k) => {
        const dd = d - glassDepth[k];
        return dd > 1e-3 || (Math.abs(dd) <= 1e-3 && i > g);
      });
      if (glassIdx.includes(i) || inFront) excluded.push(this.waves[i].mesh);
    }

    const size = this.renderer.getDrawingBufferSize(this.sizeTmp);
    if (!this.backdropTarget) {
      this.backdropTarget = this.pinSampling(
        new THREE.WebGLRenderTarget(size.x, size.y, { depthBuffer: true, stencilBuffer: false }),
      );
    } else if (this.backdropTarget.width !== size.x || this.backdropTarget.height !== size.y) {
      this.backdropTarget.setSize(size.x, size.y);
    }
    // The passes below change the renderer's clear colour and the scene background; both are
    // global state the main frame relies on, so they are put back exactly as found.
    const prevTarget = this.renderer.getRenderTarget();
    const prevClearAlpha = this.renderer.getClearAlpha();
    this.renderer.getClearColor(this.prevClear);
    const prevBg = this.scene.background;
    const restore = () => {
      this.renderer.setRenderTarget(prevTarget);
      this.renderer.setClearColor(this.prevClear, prevClearAlpha);
      this.scene.background = prevBg;
    };

    // Unbind with a 1x1 rather than null: a TSL texture node cannot hold null, and binding a target
    // as a texture while rendering into it is a framebuffer feedback loop either way.
    for (const w of this.waves) w.material.uniforms.uBackdrop.value = this.emptyTexture();
    for (const m of excluded) m.visible = false;
    this.renderer.setRenderTarget(this.backdropTarget);
    // Clear to the PAGE colour, opaque, rather than to transparent black. A transparent capture
    // forces every sample to composite over a fallback by its own alpha, and the two backends do
    // not agree on what alpha a render target hands back — the parity case showed the same window
    // washed on one and vivid on the other. An opaque capture takes alpha out of the question, and
    // it is also what is actually behind the glass: a transparent scene is showing the page.
    // setClearColor is called with the target BOUND, because three encodes the colour for whatever
    // is bound at the time.
    this.backdropClear.set(this.config.background || "#ffffff");
    this.renderer.setClearColor(this.backdropClear, 1);
    this.renderer.clear(true, true, false);
    this.renderer.render(this.scene, this.camera);
    for (const m of excluded) m.visible = true;
    for (const w of this.waves) w.material.uniforms.uBackdrop.value = this.backdropTarget.texture;

    // The two captures below want ONLY the glass sheets: no page, no other waves, no dust — a
    // particle sprite in the normal buffer decodes as a surface normal and bends the caustic
    // around it.
    const hidden: THREE.Object3D[] = [];
    const hide = (o: THREE.Object3D | undefined) => {
      if (o && o.visible) {
        o.visible = false;
        hidden.push(o);
      }
    };
    for (let i = 0; i < this.waves.length; i++) {
      if (!glassIdx.includes(i)) hide(this.waves[i].mesh);
      hide(this.waves[i].particleField?.object);
    }
    this.scene.background = null;

    // Layer count: each glass wave drawn by its COMPANION program — the same vertex stage, so the
    // count follows every twist and fold, and both faces — additively with depth off, 1/8 per
    // layer, so the channel saturates at eight folds, well past anything a ribbon does to itself.
    if (!this.layerTarget) {
      this.layerTarget = this.pinSampling(
        new THREE.WebGLRenderTarget(size.x, size.y, { depthBuffer: false, stencilBuffer: false }),
      );
    } else if (this.layerTarget.width !== size.x || this.layerTarget.height !== size.y) {
      this.layerTarget.setSize(size.x, size.y);
    }
    for (const w of this.waves) w.material.uniforms.uLayers.value = this.emptyTexture();
    const swapped: Wave[] = [];
    for (let i = 0; i < this.waves.length; i++) {
      const w = this.waves[i];
      if (!glassIdx.includes(i)) {
        this.dropLayerMaterial(w); // left the theme: no stale companion
        continue;
      }
      const sc = this.config.waves[i] ?? this.config.waves[this.config.waves.length - 1];
      const key = this.layerVariantKey(w.material);
      if (w.layerMaterial && w.layerKey !== key) this.dropLayerMaterial(w);
      if (!w.layerMaterial) {
        w.layerMaterial = this.createLayerMaterial(sc, w.material);
        w.layerKey = key;
      }
      w.mesh.material = w.layerMaterial;
      swapped.push(w);
    }
    this.renderer.setRenderTarget(this.layerTarget);
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.clear(true, false, false);
    this.renderer.render(this.scene, this.camera);
    for (const w of swapped) w.mesh.material = w.material;
    for (const w of this.waves) w.material.uniforms.uLayers.value = this.layerTarget.texture;

    for (const o of hidden) o.visible = true;
    restore();
  }

  /** Resize the post chain's render targets. */
  protected resizePost(w: number, h: number, dpr: number): void {
    this.composer.setPixelRatio(dpr);
    this.composer.setSize(w, h);
  }

  /** Release the post chain's GPU resources. */
  protected disposePost(): void {
    this.composer.dispose();
    this.backdropTarget?.dispose();
    this.backdropTarget = undefined;
    this.layerTarget?.dispose();
    this.layerTarget = undefined;
    this.empty?.dispose();
    this.empty = undefined;
  }

  /** Render exactly one frame at the current time. */
  renderOnce(): void {
    // A backend with asynchronous startup (WebGPU) is not drawable until init() resolves; the base
    // WebGL renderer sets `ready` at construction, so this never trips there.
    if (!this.ready) return;
    this.updateBackgroundVideoFrame();
    this.updateTime();
    this.applyInteraction(); // write pointer + binding uniforms (no-op when off / capturing)
    this.updateSceneFx(); // feed the particle field (before clip fitting)
    this.updateClipPlanes(); // keep near/far bracketing the scene so no camera angle clips the wave
    this.renderComposed();
    // Editor overlays (gizmo/helpers + camera-rig minimap) draw on top of the composed frame —
    // the studio subclass plugs them in here; the base renders nothing extra.
    this.onAfterRenderFrame();
  }

  /** Insert / sync / remove EACH wave's particle field — mirrors applyBloom's lazy lifecycle, per wave.
   *  An absent block or count 0 means no THREE.Points for that wave (byte-identical). The seeded buffers
   *  rebuild only when the (count, seed, edgeBias, bias) signature changes; the rest are live uniforms.
   *  configure() (the wave-shape binding) runs later in updateSceneFx, once transforms are current. */
  private applyParticles(): void {
    const loop = this.config.loopSeconds ?? 0;
    this.waves.forEach((wave, i) => {
      const sc = this.config.waves[i] ?? this.config.waves[this.config.waves.length - 1];
      const cfg = sc?.particles;
      if (cfg && cfg.count > 0) {
        if (!wave.particleField) {
          // The callback fires when a sprite image finishes rasterizing: a paused / settled
          // renderer has no next frame to pick it up, so it has to be asked to draw one.
          wave.particleField = this.createParticleField(wave, sc, () => {
            if (!this.running) this.renderOnce();
          });
          this.scene.add(wave.particleField.object);
        }
        wave.particleField.sync(cfg, loop);
      } else if (wave.particleField) {
        this.scene.remove(wave.particleField.object);
        wave.particleField.dispose();
        wave.particleField = undefined;
      }
    });
  }

  /** Per-frame placement for every wave's particle field: derive the camera's screen basis + each
   *  wave's world centre (drift radiates from there) and bind that wave's live shape (#defines +
   *  uniforms + matrixWorld) so the dust rides the SAME deform as the ribbon. Runs after refresh()'s
   *  per-wave loop so the wave transforms/uniforms are current. No allocation; a no-op when off. */
  private updateSceneFx(): void {
    let anyField = false;
    for (const w of this.waves) {
      if (w.particleField) {
        anyField = true;
        break;
      }
    }
    if (!anyField) return;
    this.camera.updateMatrixWorld();
    this.fxRight.setFromMatrixColumn(this.camera.matrixWorld, 0).normalize();
    this.fxUp.setFromMatrixColumn(this.camera.matrixWorld, 1).normalize();
    const pr = this.renderer.getPixelRatio();
    this.waves.forEach((wave, i) => {
      const field = wave.particleField;
      if (!field) return;
      const sc = this.config.waves[i] ?? this.config.waves[this.config.waves.length - 1];
      wave.mesh.updateWorldMatrix(true, false);
      wave.mesh.getWorldPosition(this.fxCenter); // drift radiates from this wave's world centre
      const frame: ParticleFrame = { center: this.fxCenter, right: this.fxRight, up: this.fxUp };
      field.frame(frame, pr);
      field.configure({
        defines: this.shapeDefines(sc),
        uniforms: wave.material.uniforms,
        matrixWorld: wave.mesh.matrixWorld,
        speed: sc.speed,
        seed: sc.seed,
      });
    });
  }

  /** The subset of waveDefines() the particle program shares: the shape gates (what waveShape reads,
   *  so the dust matches its wave's deform) plus the pointer gates (what pointerField reads, so the
   *  dust reacts to the same cursor). Every one of these is derived from CONFIG alone — live input
   *  must never reach here, or each frame would flip the define set and recompile the point program. */
  private shapeDefines(sc: WaveConfig): Record<string, string> {
    const all = this.waveDefines(sc);
    const out: Record<string, string> = {};
    for (const k of [
      "LOOP_MOTION",
      "DETAIL_OCTAVE",
      "HELIX",
      "TWIST_MOTION",
      "RADIAL",
      "PATH",
      "POINTER_FX",
      "POINTER_RIPPLES",
      "DISSOLVE",
    ]) {
      if (k in all) out[k] = "";
    }
    return out;
  }

  /** Create/dispose the interaction controller as config toggles interaction on/off. Called from
   *  refresh(); the compiled define set (POINTER_FX etc.) is handled separately by waveDefines(). */
  private syncInteraction(): void {
    const active = interactionActive(this.config);
    if (active && !this.interaction) {
      void this.loadInteraction();
    } else if (!active && this.interaction) {
      this.interaction.dispose();
      this.interaction = undefined;
      this.interactionModule = undefined;
      this.interactionTimeOffset = 0;
      // Clear any live scroll→cameraZoom multiplier left in camera.zoom: with the controller gone
      // applyBindings won't run to reset it, so recompute the zoom here (no-op when already 1).
      if (this.interactionZoom !== 1) {
        this.interactionZoom = 1;
        this.applyZoom();
      }
    }
  }

  /**
   * Fetch the interactivity runtime and attach it. Deliberately a DYNAMIC import: the controller,
   * its listeners, the applier tables and the tilt sensor are ~3.8 KB gzipped that a scene with no
   * `interaction` block never runs, and a static import would put all of it in every bundle. The
   * cost is that interaction goes live a chunk-fetch after the first frame instead of on it —
   * invisible in practice, since there is nothing to react to until a reader moves.
   *
   * A failed fetch is not fatal: the wave renders exactly as an inert one does, which is the same
   * thing that happens on a config with no interaction at all.
   */
  private async loadInteraction(): Promise<void> {
    if (this.interactionLoading) return;
    this.interactionLoading = true;
    try {
      const mod = await import("./interaction");
      // The renderer may have been disposed, or the config edited back to inert, in flight.
      if (this.disposed || this.interaction || !interactionActive(this.config)) return;
      this.interactionModule = mod;
      this.interaction = new mod.InteractionController(this.container, () => this.config);
      if (this.stagedInputs) {
        for (const [name, value] of this.stagedInputs) this.interaction.setInput(name, value);
        this.stagedInputs = undefined;
      }
      this.onInteractionReady();
    } catch {
      // Chunk unavailable (offline, a stale deploy): stay inert rather than throwing into the loop.
    } finally {
      this.interactionLoading = false;
    }
  }

  /** Hook for subclasses that hold state the controller must be told about once it exists (the
   *  studio's scroll preview). No-op in the base renderer. */
  protected onInteractionReady(): void {}

  /** Per-frame interaction write: dynamic pointer-field uniforms + bindings. No-op without a
   *  controller. While capturing it writes the REST state instead (pointer field zeroed, every bound
   *  param at its authored base) — merely skipping the write would freeze whatever live hover/scroll
   *  state the previous frame left in the uniforms, so exports wouldn't be deterministic. */
  private applyInteraction(): void {
    const ic = this.interaction;
    const mod = this.interactionModule;
    if (!ic || !mod) return; // set together, so this is "before the chunk landed"
    if (this.capturing) {
      this.applyInteractionRest(mod);
      return;
    }
    if (anyPointerFxActive(this.config)) this.applyPointerField(ic);
    this.applyBindings(ic, mod);
  }

  /** Write the capture-frame interaction state: exactly what this config renders with no input —
   *  pointer presence + ripple envelopes zeroed (vPointerFall gates every hover effect to 0) and each
   *  bound param at its authored base. Live controller state is left untouched, so the frame after
   *  the capture resumes mid-gesture; the trailing renderOnce() in captureImage restores the preview.
   *  interactionZoom is deliberately NOT reset — captureImage strips it from camera.zoom itself, and
   *  the post-capture restore depends on it being unchanged. */
  private applyInteractionRest(mod: InteractionModule): void {
    for (let i = 0; i < this.waves.length; i++) {
      const sc = this.config.waves[i] ?? this.config.waves[this.config.waves.length - 1];
      if (!wavePointerFxActive(this.config, sc)) continue;
      const u = this.waves[i].material.uniforms;
      u.uPointerActive.value = 0;
      const rAmp = u.uRippleAmp.value as number[];
      for (let r = 0; r < RIPPLE_SLOTS; r++) rAmp[r] = 0;
    }
    // Scene bindings → authored base: blur/grain write straight to the post uniforms; the time
    // offset delta is simply 0 at base. (Live applyBindings recomputes all of these next frame.)
    const sceneBindings = this.config.interaction?.bindings;
    if (sceneBindings) {
      this.interactionSceneOut.timeOffset = this.config.timeOffset ?? 0;
      this.interactionSceneOut.zoom = this.config.cameraZoom ?? 1;
      const sceneArgs = { post: this.postPass.uniforms, out: this.interactionSceneOut };
      for (const b of sceneBindings) {
        const applier = mod.SCENE_APPLIERS[b.target];
        applier.apply(applier.base(this.config), sceneArgs);
      }
    }
    if (this.interactionTimeOffset !== 0) {
      // renderOnce ran updateTime() BEFORE this, so uTime already carries the live offset for the
      // frame about to draw — zero it and re-run updateTime so the capture uses the authored time.
      this.interactionTimeOffset = 0;
      this.updateTime();
    }
    // Per-wave bindings → that wave's authored base.
    for (let i = 0; i < this.waves.length; i++) {
      const sc = this.config.waves[i];
      const bindings = sc?.interaction?.bindings;
      if (!sc || !bindings || bindings.length === 0) continue;
      const wave = this.waves[i];
      for (const b of bindings) {
        const applier = mod.WAVE_APPLIERS[b.target];
        applier.apply(applier.base(sc), { u: wave.material.uniforms, mesh: wave.mesh });
      }
    }
  }

  /** Write the dynamic pointer-field uniforms to every wave that HAS a pointer field. Position /
   *  presence are PER WAVE (each trails the cursor at its own hover smoothing); ripple origins/ages
   *  are shared. Per-wave amplitudes were already pushed statically in refresh(). */
  private applyPointerField(ic: InteractionController): void {
    const dw = this.camera.right - this.camera.left;
    const dh = this.camera.top - this.camera.bottom;
    const aspect = dh !== 0 ? dw / dh : 1;
    const ripples = ic.sample().ripples;
    // Velocity-driven agitation: the configured `agitate` is the full-gesture strength; when the
    // cursor is still the drive drops to a low idle floor, so the churn tracks how you move instead
    // of buzzing at a constant rate the whole time the cursor is merely present.
    const AGITATE_IDLE = 0.2; // fraction of `agitate` still shown when the cursor holds still
    const AGITATE_GAIN = 0.85; // how much cursor speed adds back on top (capped at full strength)
    const agitateDrive = Math.min(1, AGITATE_IDLE + AGITATE_GAIN * ic.pointerFlux());
    const vel = ic.pointerVelocity();
    for (let i = 0; i < this.waves.length; i++) {
      const sc = this.config.waves[i] ?? this.config.waves[this.config.waves.length - 1];
      if (!wavePointerFxActive(this.config, sc)) continue;
      const u = this.waves[i].material.uniforms;
      u.uPointerAgitate.value = (sc.interaction?.hover?.agitate ?? 0) * agitateDrive;
      (u.uPointerVel.value as THREE.Vector2).copy(vel);
      const f = ic.fieldFor(i);
      if (f) {
        (u.uPointer.value as THREE.Vector2).copy(f.ndc);
        u.uPointerActive.value = f.presence;
      } else {
        u.uPointerActive.value = 0; // wave not advanced by update() yet → rest (no hover)
      }
      u.uPointerAspect.value = aspect;
      const rOrigin = u.uRippleOrigin.value as THREE.Vector2[];
      const rAge = u.uRippleAge.value as number[];
      const rAmp = u.uRippleAmp.value as number[];
      for (let r = 0; r < RIPPLE_SLOTS; r++) {
        rOrigin[r].copy(ripples[r].origin);
        rAge[r] = ripples[r].age;
        rAmp[r] = ripples[r].amp;
      }
    }
  }

  /** Evaluate bindings via the applier tables: value = mix(from ?? base, to, smoothedSource). Scene
   *  bindings drive scene params; each wave's bindings drive that wave's uniforms. */
  private applyBindings(ic: InteractionController, mod: InteractionModule): void {
    // Scene bindings → scene params. Seed out-params at base; appliers overwrite only what they drive,
    // so with no scene binding these stay at base → interactionTimeOffset 0 / interactionZoom 1.
    this.interactionSceneOut.timeOffset = this.config.timeOffset ?? 0;
    this.interactionSceneOut.zoom = this.config.cameraZoom ?? 1;
    const sceneArgs = { post: this.postPass.uniforms, out: this.interactionSceneOut };
    for (const b of this.config.interaction?.bindings ?? []) {
      const applier = mod.SCENE_APPLIERS[b.target];
      const value = THREE.MathUtils.lerp(
        b.from ?? applier.base(this.config),
        b.to,
        ic.bindingValue(b),
      );
      applier.apply(value, sceneArgs);
    }
    // Per-wave bindings → that wave's uniforms / mesh.
    for (let i = 0; i < this.waves.length; i++) {
      const sc = this.config.waves[i];
      const bindings = sc?.interaction?.bindings;
      if (!sc || !bindings || bindings.length === 0) continue;
      const wave = this.waves[i];
      for (const b of bindings) {
        const applier = mod.WAVE_APPLIERS[b.target];
        const value = THREE.MathUtils.lerp(b.from ?? applier.base(sc), b.to, ic.bindingValue(b));
        applier.apply(value, { u: wave.material.uniforms, mesh: wave.mesh });
      }
    }
    // interactionTimeOffset is the DELTA over config.timeOffset (updateTime adds both together).
    this.interactionTimeOffset =
      this.interactionSceneOut.timeOffset - (this.config.timeOffset ?? 0);
    // interactionZoom is a MULTIPLIER over config.cameraZoom (applyZoom multiplies both). This runs
    // even in the studio (where orbit owns the camera) so a scroll→cameraZoom reaction previews:
    // applyZoom only re-fires when the multiplier actually CHANGES (i.e. you scrub the scroll
    // preview), so it never fights an idle orbit; writeCameraToConfig divides it back out so it can't
    // bake into the saved/exported config, and captureImage strips it so posters use the authored zoom.
    const nextZoom = this.interactionSceneOut.zoom / (this.config.cameraZoom || 1);
    if (nextZoom !== this.interactionZoom) {
      this.interactionZoom = nextZoom;
      this.applyZoom();
    }
  }

  /** Feed a `custom:<name>` interaction input (developer API). No-op when interaction is off.
   *  Values fed before the interaction chunk lands are STAGED (last one per name wins) and replayed
   *  when it does — otherwise a one-shot input sent right after `onReady` would vanish into the
   *  fetch window. */
  setInteractionInput(name: string, value: number): void {
    if (this.interaction) {
      this.interaction.setInput(name, value);
      return;
    }
    if (typeof name !== "string" || !Number.isFinite(value)) return;
    if (!interactionActive(this.config)) return; // nothing will ever consume it
    (this.stagedInputs ??= new Map()).set(name, value);
  }

  /**
   * Explicitly ask for the device-orientation sensor. OPTIONAL, and on iOS it opens a modal
   * permission dialog — so this belongs to a page where tilt is the point, not to a decorative
   * background, which should simply go without tilt there. Nothing calls this for you.
   *
   * CALL IT FROM A USER GESTURE: iOS 13+ only grants the sensor from inside a tap handler, and
   * awaiting anything before it (a fetch, a timeout) spends the gesture. Resolves true once
   * readings can flow — false when
   * the platform has no sensor, the scene declares no `interaction.tilt`, or the reader refused.
   * Where no permission is required the sensor is already live and this resolves true.
   */
  enableTilt(): Promise<boolean> {
    // NOT awaited before the permission call: iOS only grants the sensor to a synchronous chain
    // from the gesture, so this hands straight to the controller. In the window before the
    // interaction chunk lands there is nothing to hand to — start the fetch and report false, and
    // the reader's next tap works. (That window is the first frames after mount: any tilt binding
    // makes the layer active, so the fetch begins on the first refresh, long before a tap.)
    if (!this.interaction) {
      if (interactionActive(this.config)) void this.loadInteraction();
      return Promise.resolve(false);
    }
    return this.interaction.enableTilt();
  }

  /** Where the tilt sensor stands. `"prompt"` is exactly when a tap-to-enable affordance helps. */
  tiltStatus(): TiltStatus {
    if (this.interaction) return this.interaction.tiltStatus();
    // Before the chunk lands there is no sensor to ask, but the platform check needs no chunk.
    const supported =
      typeof window !== "undefined" && typeof window.DeviceOrientationEvent !== "undefined";
    return supported ? "prompt" : "unsupported";
  }

  /** Take the next orientation reading as the neutral pose — for when the reader has changed grip. */
  recenterTilt(): void {
    this.interaction?.recenterTilt();
  }

  /** Re-evaluate play/pause after `config.paused` changes. */
  refreshPlayback(): void {
    this.updateRunning();
  }

  /** Jump the camera to the config's authored framing (cameraPosition / cameraTarget /
   *  cameraZoom). Called on whole-config swaps (preset / reset / randomize / import). The base
   *  applies the pose directly; the studio subclass overrides it to also drive the orbit target
   *  and sync the panel. Hook ⑤. */
  protected applyCameraFromConfig(): void {
    const p = this.config.cameraPosition;
    const tg = this.config.cameraTarget;
    this.camera.position.set(p.x, p.y, p.z);
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(tg.x, tg.y, tg.z);
    this.applyZoom();
    if (!this.running) this.renderOnce();
  }

  // ---- Editor hook points (no-ops in the base; the studio subclass overrides them) ----

  /** Hook ①: true while orbit or an edit gizmo owns the camera, so refresh() won't reset it. */
  protected isCameraExternallyDriven(): boolean {
    return false;
  }

  /** Hook ②: called at the end of refresh(), before the trailing renderOnce(). */
  protected onAfterRefresh(): void {}

  /** Hook ③: called at the end of renderOnce(), after the composed frame is drawn. */
  protected onAfterRenderFrame(): void {}

  /** Hook ④: called at the end of resize(), before the trailing renderOnce(). */
  protected onAfterResize(): void {}

  /** Responsive ortho zoom: map the FRAME_W × FRAME_H reference frame onto the canvas (per
   *  config.cameraFit / cameraMinVisibleWidth — see {@link frameZoom}) so the wave frames the same
   *  at any size/aspect/dpr, times the user's cameraZoom. */
  protected applyZoom(): void {
    const dw = this.camera.right - this.camera.left; // device px (set in resize)
    const dh = this.camera.top - this.camera.bottom;
    // A cameraZoom binding multiplies in here. It stays 1 unless a binding drives it; when one does,
    // writeCameraToConfig divides it back out (so the studio's orbit-persisted config isn't polluted)
    // and captureImage strips it from camera.zoom (so exports use the authored framing).
    this.camera.zoom =
      this.baseFrameZoom(dw, dh) * (this.config.cameraZoom ?? 1) * this.interactionZoom;
    this.camera.updateProjectionMatrix();
  }

  /** The responsive base zoom for the current config's framing policy, before the cameraZoom
   *  multiplier. Subclasses invert this to recover cameraZoom from a live camera. */
  protected baseFrameZoom(dw: number, dh: number): number {
    return frameZoom(
      dw,
      dh,
      this.config.cameraFit ?? "cover",
      this.config.cameraMinVisibleWidth ?? 0,
    );
  }

  /** Fit the orthographic near/far planes to the scene before every render, so no part of a wave
   *  is ever clipped as the camera orbits / dollies / pans (or when waves are added or scaled).
   *
   *  The camera is *constructed* with fixed 1..10000 planes that only suit the authored hero
   *  framing; once the view moves, the wave's depth extent along the view axis easily crosses
   *  them and the GPU hard-slices the geometry along a flat plane — chunks of the wave vanish.
   *
   *  The in-shader twist rotates each vertex about its LOCAL origin, so it can never move a vertex
   *  further from that origin than the base geometry already sits. A sphere at each mesh's origin
   *  (radius = base extent × the mesh's largest world scale, plus the Y displacement, ×1.2 slack)
   *  therefore safely contains the fully-deformed wave. We union those, then bracket the union
   *  along the view axis with a margin. Bracketing to the scene (rather than a fixed huge slab)
   *  keeps clip-space depth scene-normalised — so the wireframe theme's depth fade, which reads
   *  gl_Position.z, looks the same at any camera distance instead of washing out. Runs each frame;
   *  it's a handful of vector ops over 1–8 meshes with no allocation. */
  private updateClipPlanes(): void {
    this.clipBox.makeEmpty();
    for (let i = 0; i < this.waves.length; i++) {
      const wave = this.waves[i];
      const mesh = wave.mesh;
      mesh.updateWorldMatrix(true, false);
      const bs = mesh.geometry.boundingSphere;
      if (!bs) continue;
      // The twist pivot (the mesh's local origin) in world space = the safe sphere's centre.
      const center = this.clipTmpA.setFromMatrixPosition(mesh.matrixWorld);
      const disp = Math.abs(Number(wave.material.uniforms.uDispAmount.value) || 0);
      // Extra wave-local displacement THIS wave's pointer field can add (agitation + push/wake +
      // ripple — worst case they all stack at the cursor), so the deformed surface never crosses the
      // fitted near/far planes. 0 when off → byte-identical.
      const sc = this.config.waves[i] ?? this.config.waves[this.config.waves.length - 1];
      let pointerDisp = 0;
      if (wavePointerFxActive(this.config, sc)) {
        const h = sc.interaction?.hover;
        pointerDisp =
          (h?.agitate ?? 0) +
          Math.abs(h?.push ?? 0) +
          (h?.wake ?? 0) +
          (sc.interaction?.press?.ripple ?? 0);
      }
      const localRadius = bs.center.length() + bs.radius + disp + pointerDisp;
      // This wave's dust (if any) spawns on its surface and drifts OUTWARD by up to `drift` world
      // units as it ages — added post-scale so the particles never cross the fitted near/far. No field
      // / drift 0 → byte-identical.
      const drift = wave.particleField ? Math.abs(sc.particles?.drift ?? 0) : 0;
      const radius = localRadius * mesh.matrixWorld.getMaxScaleOnAxis() * 1.2 + drift;
      // Enclose this wave's sphere by adding its axis-aligned bounding cube corners.
      this.clipBox.expandByPoint(this.clipTmpB.copy(center).addScalar(radius));
      this.clipBox.expandByPoint(this.clipTmpB.copy(center).addScalar(-radius));
    }
    if (this.clipBox.isEmpty()) return;
    this.clipBox.getBoundingSphere(this.clipSphere);
    const viewDir = this.camera.getWorldDirection(this.clipTmpA); // normalised view axis
    const centerDepth = this.clipTmpB
      .copy(this.clipSphere.center)
      .sub(this.camera.position)
      .dot(viewDir);
    const radius = this.clipSphere.radius;
    const margin = radius * 0.25 + 10;
    // Orthographic: a negative near is legal — the slab may extend behind the camera origin.
    this.camera.near = centerDepth - radius - margin;
    this.camera.far = centerDepth + radius + margin;
    this.camera.updateProjectionMatrix();
  }

  /** A world-space position delta that drops a duplicated wave into open frame space beside the
   *  one it was copied from — screen-left and a touch down, sized to the visible frame — instead
   *  of hidden exactly on top of it or (for the hero, which fills the right of the frame) pushed
   *  off-frame. Camera-relative: it's "left on screen" no matter how the view is rotated/zoomed,
   *  because it's built from the camera's right/up axes and the frame's visible world size. */

  async captureImage(
    mime: string,
    transparent = true,
    quality?: number,
    time?: number,
  ): Promise<Blob> {
    const prevBg = this.config.transparentBackground;
    if (transparent !== prevBg) {
      this.config.transparentBackground = transparent;
      this.applyBackground();
    }
    // Deterministic frame: render at a fixed animation-time (with the ease-in ramp forced full) so
    // a captured poster is reproducible instead of whatever frame happened to be on screen — pass
    // time = 0 for the frame the wave opens on. Restored in `finally`. Undefined = the live frame.
    const fixTime = time !== undefined;
    const prevTime = this.time;
    const prevRamp = this.introTimeRamp;
    if (fixTime) {
      this.time = time;
      this.introTimeRamp = 1;
    }
    let blob: Blob | null = null;
    // Exports use the AUTHORED framing — strip any live scroll→cameraZoom multiplier from camera.zoom
    // for the capture render (config itself is never polluted, so code/embed exports are already
    // clean; this covers the pixel capture). The trailing renderOnce() restores the live preview.
    const prevZoom = this.camera.zoom;
    const strippingZoom = this.interactionZoom !== 1;
    try {
      this.capturing = true;
      if (strippingZoom) {
        this.camera.zoom = prevZoom / this.interactionZoom;
        this.camera.updateProjectionMatrix();
      }
      this.renderOnce();
      blob = await new Promise<Blob | null>((resolve) =>
        this.canvas.toBlob(resolve, mime, quality),
      );
    } finally {
      this.capturing = false;
      if (strippingZoom) {
        this.camera.zoom = prevZoom;
        this.camera.updateProjectionMatrix();
      }
      if (transparent !== prevBg) {
        this.config.transparentBackground = prevBg;
        this.applyBackground();
      }
      if (fixTime) {
        this.time = prevTime;
        this.introTimeRamp = prevRamp;
      }
      this.renderOnce();
    }
    if (!blob || blob.type !== mime) throw new Error(`Failed to capture ${mime}`);
    return blob;
  }

  captureStream(fps = 60): MediaStream {
    return this.canvas.captureStream(fps);
  }

  get canvas(): HTMLCanvasElement {
    return this.renderer.domElement;
  }

  getConfig(): StudioConfig {
    return this.config;
  }

  /**
   * Replace the scene's lights and push ONLY their uniforms — no config re-normalisation, no
   * camera reset, no palette work — so it is safe to call every frame for a light that follows
   * something on the page (a button, the cursor). `setConfig()` / the handle's `set()` do the
   * whole refresh; this is the narrow path the studio's light gizmo has always used. The lights
   * are repaired in place the way a loaded config's are (`normalizeLights`), so a bad entry can't
   * reach the shader.
   */
  setLights(lights: LightConfig[]): void {
    this.config.lights = lights;
    normalizeLights(this.config);
    for (const wave of this.waves)
      this.writeLightUniforms(wave.material.uniforms, this.config.lights);
    if (!this.running) this.renderOnce();
  }

  /** The light uniforms for one wave, from a light list: the one writer shared by refresh() and
   *  setLights(), so the two can't disagree. Slots past the list are switched off, not cleared. */
  private writeLightUniforms(u: Wave["material"]["uniforms"], lights: LightConfig[]): void {
    u.uNumLights.value = Math.min(lights.length, MAX_LIGHTS);
    const lPos = u.uLightPos.value as THREE.Vector3[];
    const lCol = u.uLightColor.value as THREE.Vector3[];
    const lInt = u.uLightIntensity.value as number[];
    const lSpread = u.uLightSpread.value as number[];
    for (let li = 0; li < MAX_LIGHTS; li++) {
      const light = lights[li];
      if (light) {
        lPos[li].set(light.position.x, light.position.y, light.position.z);
        hexToLinearVec3(light.color, lCol[li]);
        lInt[li] = light.intensity;
        lSpread[li] = light.spread ?? 0;
      } else {
        lInt[li] = 0;
      }
    }
  }

  setConfig(config: StudioConfig): void {
    const next = ensureStudioConfig(config);
    const structural =
      next.waves.length !== this.waves.length || next.quality !== this.config.quality;
    this.config = next;
    if (structural) this.rebuild();
    else this.refresh();
    // A whole new config (preset/reset/randomize/import) carries its own authored framing —
    // apply it even in the studio, where refresh() leaves the camera to orbit. Without this,
    // selecting a preset updated the wave but kept the previous camera (wrong framing).
    this.applyCameraFromConfig();
  }

  dispose(): void {
    this.disposed = true; // an interaction chunk still in flight must not attach to a dead renderer
    cancelAnimationFrame(this.rafId);
    cancelAnimationFrame(this.resizeRaf); // a coalesced resize may still be queued
    this.running = false;
    this.interaction?.dispose();
    this.interaction = undefined;
    this.interactionModule = undefined;
    this.resizeObserver.disconnect();
    this.intersectionObserver.disconnect();
    this.motionQuery.removeEventListener("change", this.onMotionChange);
    this.dprQuery?.removeEventListener("change", this.onDprChange);
    document.removeEventListener("visibilitychange", this.onVisibilityChange);
    this.renderer.domElement.removeEventListener("webglcontextlost", this.onContextLost);
    this.renderer.domElement.removeEventListener("webglcontextrestored", this.onContextRestored);
    this.clearBackgroundVideo();
    this.backgroundTexture?.dispose();
    for (const s of this.waves) {
      s.material.dispose();
      s.layerMaterial?.dispose();
      s.geometry.dispose();
      s.palette.dispose();
      s.particleField?.dispose();
      s.pathTexture?.dispose();
    }
    this.bloomPass?.dispose();
    this.ditherPass?.dispose();
    this.innerLightPass?.dispose();
    this.halftonePass?.dispose();
    this.heatmapPass?.dispose();
    this.paperTexturePass?.dispose();
    this.halftoneCmykPass?.dispose();
    this.disposePost();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
