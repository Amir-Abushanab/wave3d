import { Pane } from "tweakpane";
import waveStudioLogoUrl from "../assets/favicon.png?inline";
import principleStashMark1x from "../assets/principle-stash-mark-dark@1x.png?inline";
import principleStashMark2x from "../assets/principle-stash-mark-dark@2x.png?inline";
import principleStashMark3x from "../assets/principle-stash-mark-dark@3x.png?inline";
import { injectStyleOnce } from "../util/dom";
import { flashButtonSuccess, flashButtonError } from "./buttonFeedback";
import { showPathHints, showWaveHints } from "./PathHintBar";
import { roundTo } from "../util/math";
import {
  resizeWaves,
  createLight,
  DEFAULT_LIGHT_POSITION,
  createNoiseBand,
  ensureSceneDefaults,
  ensureStudioConfig,
  normalizeWave,
  MAX_COLORS,
  MAX_LIGHTS,
  MAX_MESH_POINTS,
  MAX_NOISE_BANDS,
  MAX_WAVES,
} from "@wave3d/core";
import type {
  DissolveAxis,
  ParticleShape,
  StudioConfig,
  WaveConfig,
  WaveInteractionConfig,
  WaveInteractionBinding,
  WaveInteractionTarget,
  SceneInteractionBinding,
  SceneInteractionTarget,
} from "@wave3d/core";
import {
  randomizeGradient,
  randomizeColor,
  randomizeBackground,
  randomizeSpine,
  randomizeTransform,
  randomizeTwist,
  randomizeFinish,
  randomizeLights,
  randomizeGlobal,
  randomizePostFx,
  randomizeWave,
} from "@wave3d/core/studio";
import type { GizmoMode, StudioWaveRenderer } from "@wave3d/core/studio";
import { PALETTE_MAPS, buildPaletteCanvas, paletteMapCanvas } from "@wave3d/core/renderer";
import { buildHeroPaletteCanvas } from "@wave3d/core/renderer";
import { PARTICLE_PRESETS } from "@wave3d/core/presets";
import { GradientEditor } from "./GradientEditor";
import { MeshGradientEditor } from "./MeshGradientEditor";
import { PaletteDropdown } from "./PaletteDropdown";
import { buildParticleStyleCanvas } from "./particleStyleThumb";
import type { PaletteOption } from "./PaletteDropdown";
import { getPresetThumb } from "./presetThumbs";
import { applyControlHints, hideControlHint } from "./controlHints";
import {
  applyCustomExportDimension,
  applyExportPreset,
  canExportImageFormat,
  canRecordFormat,
  canRecordWebpAnimation,
  captureExportAspectRatio,
  CUSTOM_EXPORT_PRESET,
  EXPORT_PRESETS,
  IMAGE_FORMATS,
  exportGpuWarning,
} from "../output/formats";
import type { ExportSize, ImageFormat, RecordFormat } from "../output/formats";

/** Pick an IMAGE only, as a data: URI. Separate from pickMediaDataUrl (which also takes video)
 *  because particle artwork has no video path — and SVG is listed first to advertise it as the
 *  preferred format: it is a fraction of a PNG's bytes, and this string is embedded in save-states
 *  and share links. */
/** Sprite size floor applied on upload — see the note at the call site. */
const SPRITE_MIN_SIZE = 16;

function pickImageDataUrl(onLoad: (url: string) => void, onCancel?: () => void): void {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = "image/svg+xml,image/*";
  // Dismissing the OS file dialog fires `cancel`, which is how the shape dropdown puts itself back
  // instead of sitting on "sprite" with nothing to draw. Where `cancel` isn't supported nothing
  // fires, so the dropdown reads "sprite" while the config still holds the previous shape — cosmetic
  // only (nothing is written until a file arrives), and the next change to any control resolves it.
  if (onCancel) input.addEventListener("cancel", onCancel, { once: true });
  input.addEventListener(
    "change",
    () => {
      const file = input.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.addEventListener(
        "load",
        () => {
          if (typeof reader.result === "string") onLoad(reader.result);
        },
        { once: true },
      );
      reader.readAsDataURL(file);
    },
    { once: true },
  );
  input.click();
}

function pickMediaDataUrl(onLoad: (url: string, kind: "image" | "video") => void): void {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = "image/*,video/*";
  input.addEventListener(
    "change",
    () => {
      const file = input.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.addEventListener(
        "load",
        () => {
          if (typeof reader.result === "string")
            onLoad(reader.result, file.type.startsWith("video/") ? "video" : "image");
        },
        { once: true },
      );
      reader.readAsDataURL(file);
    },
    { once: true },
  );
  input.click();
}

export interface PanelHooks {
  presetOptions?: Record<string, string>;
  /** Name of the preset the app loads on startup, so the Global → preset dropdown shows it. */
  defaultPreset?: string;
  onPreset?: (name: string) => void;
  onRandomize?: () => void;
  onReset?: () => void;
  onExportConfig?: () => void;
  // Export hooks may return a promise; the panel awaits it to flash success on the button when it
  // actually finishes.
  onImportConfig?: () => void;
  /** Open the "Edit config" dialog — view/manipulate the whole config as JSON and apply it. */
  onEditConfig?: () => void;
  onExportImage?: (format: ImageFormat, quality: number) => void | Promise<void>;
  onExportEmbed?: () => void | Promise<void>;
  onExportCode?: () => void;
  onExportWallpaper?: () => void | Promise<void>;
  onCopyLink?: () => Promise<boolean> | void;
  /** Which renderer backend the studio booted with — selects the Actions → renderer control. */
  backend?: "webgl" | "webgpu";
  /** Switch the preview renderer backend. Backends are chosen at boot, so the app reloads
   *  (carrying the live config across in the share-link hash). */
  onBackendChange?: (backend: "webgl" | "webgpu") => void;
  onPublishToGallery?: () => void;
  onToggleRecord?: (format: RecordFormat, webpQuality: number) => void;
  /** Fired after any change that mutates the document config, so the app can record undo/redo
   *  history. Called liberally (continuous during drags) — the History layer coalesces. */
  onEdit?: () => void;
  exportSize?: ExportSize;
  onExportSizeChange?: () => void;
  /** Fired with true/false as the pointer/focus enters/leaves the size controls, so the app can
   *  reveal the export-area readout for live feedback while you adjust the dimensions. */
  onSizeControlsActive?: (active: boolean) => void;
  /** Open (toggle) the scroll-test overlay — a scrollable surface over the wave for testing
   *  `scroll` / `scrollVelocity` reactions by actually scrolling (companion to the preview slider). */
  onOpenScrollTest?: () => void;
}

/**
 * Tweakpane control panel. Bindings mutate the shared config in place and ask
 * the renderer to refresh; structural changes (wave count, quality) rebuild
 * geometry, and wave-count also rebuilds the panel.
 */
type FolderApi = ReturnType<Pane["addFolder"]>;
type MkFolder = (title: string, expanded: boolean) => FolderApi;
type RandomBtn = (folder: FolderApi, fn: (c: StudioConfig) => void, after?: () => void) => void;
type VecRows = (
  folder: FolderApi,
  obj: object,
  label: string,
  opts: { min?: number; max?: number; step?: number },
  axisLabels?: [string, string, string],
) => void;

/** Move a freshly-added button to the top of its folder, so every section leads with its 🎲
 *  in the same spot — regardless of when it's added during a build (Tweakpane only ever appends). */
function seatRandomAtTop(folder: FolderApi, el: HTMLElement): void {
  const root = folder.element;
  const content = (root.querySelector(".tp-fldv_c") as HTMLElement | null) ?? root;
  content.prepend(el);
}

/** Mark a binding's row so a thin rule renders below it, grouping adjacent Post FX knobs. Uses a
 *  CSS class (a border on the row), NOT an inserted node — Tweakpane's rack re-syncs its DOM and
 *  would orphan any foreign child to the bottom of the section. */
function sepAfter(binding: { element: HTMLElement }): void {
  binding.element.classList.add("wv-sep");
}

/**
 * "Tasteful Randomize" wears an animated gradient border — rolling it is the fastest way for a
 * newcomer to grok what the whole tool does, so we make the button catch the eye. Implementation
 * notes:
 *   • A masked `::after` ring paints the gradient over the button's *native* fill + hover and adds
 *     no layout box, so it stays pixel-aligned with the sibling action buttons.
 *   • `@property --wv-ra-angle` makes the conic angle animatable (the ring slowly rotates, with a
 *     soft glint sweeping around it); engines without `@property` just render a static gradient ring.
 *   • All motion is dropped under prefers-reduced-motion.
 */
const RANDOMIZE_ALL_CSS = `
@property --wv-ra-angle {
  syntax: "<angle>";
  inherits: false;
  initial-value: 0deg;
}
.wv-randomize-all .tp-btnv_b {
  position: relative;
}
.wv-randomize-all .tp-btnv_b::after {
  content: "";
  position: absolute;
  inset: 0;
  border-radius: inherit;
  padding: 1.5px;
  background: conic-gradient(from var(--wv-ra-angle, 0deg),
    #ff6ea9, #ffb14e, #ffe86b, #eafff5, #5fe3a1, #4fc9ff, #9b7bff, #ff6ea9);
  -webkit-mask:
    linear-gradient(#000 0 0) content-box,
    linear-gradient(#000 0 0);
  mask:
    linear-gradient(#000 0 0) content-box,
    linear-gradient(#000 0 0);
  -webkit-mask-composite: xor;
  mask-composite: exclude;
  pointer-events: none;
  animation: wv-ra-spin 5s linear infinite;
}
@keyframes wv-ra-spin {
  to { --wv-ra-angle: 360deg; }
}
@media (prefers-reduced-motion: reduce) {
  .wv-randomize-all .tp-btnv_b::after { animation: none; }
}
`;

// ---- Interaction authoring (per-wave response + shared scene inputs) ----

/** Binding-source options for the studio dropdowns (custom:* is a developer API — not authorable). */
const IX_SOURCE_OPTIONS: Record<string, string> = {
  Off: "off",
  Scroll: "scroll",
  Hover: "hover",
  "Pointer X": "pointerX",
  "Pointer Y": "pointerY",
  "Pointer speed": "pointerSpeed",
  Press: "press",
  "Scroll velocity": "scrollVelocity",
  Appear: "appear",
  // Phone/tablet only, and inert in this editor — a desktop has no orientation sensor, so these two
  // sit at their 0.5 rest here and only move on the published page.
  "Tilt X": "tiltX",
  "Tilt Y": "tiltY",
};
/** Per-wave binding targets. */
const IX_WAVE_TARGETS: Record<string, WaveInteractionTarget> = {
  "Displace amount": "displaceAmount",
  "Detail amount": "detailAmount",
  "Twist power X": "twistPowerX",
  "Twist power Y": "twistPowerY",
  "Twist power Z": "twistPowerZ",
  "Twist freq X": "twistFrequencyX",
  "Twist freq Y": "twistFrequencyY",
  "Twist freq Z": "twistFrequencyZ",
  "Helix phase": "helixPhase",
  "Helix turns": "helixTurns",
  "Helix radius": "helixRadius",
  "Dissolve amount": "dissolveAmount",
  "Hue shift": "hueShift",
  "Gradient shift": "gradientShift",
  Saturation: "colorSaturation",
  Opacity: "opacity",
  "Line thickness": "lineThickness",
  "Line amount": "lineAmount",
  "Fiber strength": "fiberStrength",
  Sheen: "sheen",
  Iridescence: "iridescence",
  "Position X": "positionX",
  "Position Y": "positionY",
};
/** Scene-level binding targets (shared post / camera / time). */
const IX_SCENE_TARGETS: Record<string, SceneInteractionTarget> = {
  "Time offset": "timeOffset",
  "Camera zoom": "cameraZoom",
  Blur: "blur",
  Grain: "grain",
};

/** Default "to (at full)" per binding target — the value the param reaches at full input. A blanket
 *  1 is invisible for wide-range params (hueShift is ±180°, so scroll→hueShift barely moved), so each
 *  target seeds a clearly-visible swing scaled to its own range. Used for a fresh slot and re-seeded
 *  when you switch the target. Anything unlisted falls back to 1. */
const IX_TARGET_DEFAULT_TO: Record<string, number> = {
  // Wave targets (ranges mirror the section sliders).
  displaceAmount: 6, // ±12
  detailAmount: 3, // ±6
  twistPowerX: 4, // 0..8
  twistPowerY: 4,
  twistPowerZ: 4,
  twistFrequencyX: 1.5, // ±2
  twistFrequencyY: 1.5,
  twistFrequencyZ: 1.5,
  helixPhase: 360, // a full turn — scroll→phase spins the coil exactly once
  helixTurns: 6, // 0..12
  helixRadius: 200, // ±300
  dissolveAmount: 1, // 0..1 — sweep the front all the way through, so the wave fully disintegrates
  hueShift: 180, // ±180°
  gradientShift: 0.6, // 0..0.6
  colorSaturation: 2, // 0..2
  opacity: 0, // rest is usually 1 (full), so sweep toward 0 → a fade, not a no-op
  lineThickness: 3, // 0..3
  lineAmount: 900, // 1..1200
  fiberStrength: 1, // 0..1
  sheen: 2, // 0..2
  iridescence: 1, // 0..1
  positionX: 300, // ±600
  positionY: 300,
  // Scene targets.
  timeOffset: 20, // 0..60 (scrub the animation)
  cameraZoom: 1.8, // multiplier over the authored zoom
  blur: 0.15, // 0..0.3
  grain: 2, // 0..3
};
const defaultToFor = (target: string): number => IX_TARGET_DEFAULT_TO[target] ?? 1;

/** Panel-local model for one binding slot. */
interface UiSlot {
  source: string; // "off" | InteractionSource
  target: string; // a wave or scene target name
  fromBase: boolean;
  from: number;
  to: number;
  smoothing: number;
}
/** Build a slot's UI model from a loaded binding (or a blank slot with `defaultTarget`). */
function uiSlotFrom(
  b: { source: string; target: string; from?: number; to: number; smoothing?: number } | undefined,
  defaultTarget: string,
): UiSlot {
  const target = b?.target ?? defaultTarget;
  return {
    source: b ? b.source : "off",
    target,
    fromBase: !b || b.from === undefined,
    from: b?.from ?? 0,
    to: b?.to ?? defaultToFor(target),
    smoothing: b?.smoothing ?? 0.25,
  };
}
/** Compact UI slots to serialized bindings (drop "off"; omit default from/smoothing), keeping any
 *  preserved (custom:* / overflow) bindings the studio can't author. */
function compactSlots(
  slots: UiSlot[],
): Array<{ source: string; target: string; from?: number; to: number; smoothing?: number }> {
  const out: Array<{
    source: string;
    target: string;
    from?: number;
    to: number;
    smoothing?: number;
  }> = [];
  for (const s of slots) {
    if (s.source === "off") continue;
    const b: { source: string; target: string; from?: number; to: number; smoothing?: number } = {
      source: s.source,
      target: s.target,
      to: s.to,
    };
    if (!s.fromBase) b.from = s.from;
    if (s.smoothing !== 0.25) b.smoothing = s.smoothing;
    out.push(b);
  }
  return out;
}

export class ControlPanel {
  private pane!: Pane;
  /** Per-wave colour editors (one set per wave's Color & Gradient sub-folder). */
  private waveGradientEditors: GradientEditor[] = [];
  private waveMeshEditors: MeshGradientEditor[] = [];
  private wavePaletteDropdowns: PaletteDropdown[] = [];
  private backgroundGradientEditor?: GradientEditor;
  private backgroundMeshEditor?: MeshGradientEditor;
  private backgroundGradientDropdown?: PaletteDropdown;
  private backgroundImageDropdown?: PaletteDropdown;
  private readonly state = {
    recording: false,
    recordFormat: "mp4" as RecordFormat, // MP4 is the most shareable; falls back to WebM if unsupported
    imageFormat: "webp" as ImageFormat, // WebP: small + supports transparency; falls back if unsupported
    imageQuality: 0.92,
    webpQuality: 0.9, // animated-WebP recording quality (0.1–1)
  };
  /** Remembered expanded/collapsed state of top-level folders, by title, so a
   *  panel rebuild (e.g. on wave-count change) doesn't reset them. */
  private foldState: Record<string, boolean> = {};
  private folders: Array<{ title: string; api: FolderApi }> = [];
  /** Each wave's folder, by index, so selecting a wave in the viewport can reveal its config.
   *  Rebuilt with the pane — a rebuild replaces every element, so stale nodes must not linger. */
  private waveFolders = new Map<number, { self: FolderApi; parent: FolderApi }>();
  /** The wave the viewport has selected, kept across rebuilds: a rebuild throws the folders away,
   *  and the highlight has to survive it or selecting a wave that triggers one (path mode does)
   *  would flash and vanish. */
  private focusedWave: number | null = null;
  /** Guards the camera two-way sync: refresh() re-emits 'change' for updated bindings, and
   *  without the guard orbiting writes camera state -> refresh re-fires the slider's change ->
   *  the camera moves again -> a feedback loop that makes the view jump. */
  private camSyncing = false;
  /** Orbit-style camera proxy shown in the Camera folder, two-way synced with the live camera.
   *  The camera is orthographic, so the framing knob is `zoom` (not fov); `distance` stays
   *  internal (orbit positioning only - it doesn't change ortho size). */
  private readonly camP = { azimuth: 0, elevation: 0, distance: 5000, panX: 0, panY: 0, zoom: 1 };
  private searchQuery = "";
  private syncingOutput = false;
  /** Name of the last-applied preset, shown in the Global → preset dropdown. Persists
   *  across panel rebuilds (every preset apply rebuilds the panel), and reverts to "—"
   *  when the user manually edits any control — so the label stays honest and the same
   *  preset can be re-selected. */
  private selectedPreset = "—";
  private presetDropdown?: PaletteDropdown;
  /** The Output → record button, so its label can flip Record ⇄ Stop while recording. */
  private recordBtn?: ReturnType<FolderApi["addButton"]>;
  private recordCapHint?: HTMLElement;

  constructor(
    private readonly container: HTMLElement,
    private readonly renderer: StudioWaveRenderer,
    private config: StudioConfig,
    private readonly hooks: PanelHooks = {},
  ) {
    if (hooks.defaultPreset) this.selectedPreset = hooks.defaultPreset;
    this.buildSafely();
    window.addEventListener("keydown", this.onKeyDown);
  }

  /** Delete / Backspace removes the SELECTED wave — the one a double-click focused, which is the
   *  same wave the panel has scrolled to and ringed. Ignored while typing: Backspace in a text
   *  field is how you erase a character, and a rename box is exactly where you use it. */
  private onKeyDown = (e: KeyboardEvent): void => {
    if (e.key !== "Delete" && e.key !== "Backspace") return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const t = e.target instanceof HTMLElement ? e.target : null;
    if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) return;
    if (this.focusedWave === null || this.config.waves.length <= 1) return;
    e.preventDefault();
    this.deleteWave(this.focusedWave);
  };

  setConfig(config: StudioConfig, presetName = "—"): void {
    this.config = config;
    this.selectedPreset = presetName;
    this.scheduleRebuild();
  }

  /** Revert the preset label to "—" after a manual edit, so it doesn't claim a preset the
   *  config no longer matches (and so re-selecting that preset fires a change again). */
  private clearPresetIndicator(): void {
    if (this.selectedPreset === "—") return;
    this.selectedPreset = "—";
    this.presetDropdown?.refresh();
  }

  /** The current preset-dropdown label ("—" after a manual edit); used to tag history entries. */
  getPresetLabel(): string {
    return this.selectedPreset;
  }

  /** Redraw the preset picker's thumbnails once they've finished rendering offscreen. */
  refreshPresetThumbs(): void {
    this.presetDropdown?.refresh();
  }

  setRecording(on: boolean): void {
    this.state.recording = on;
    // The on-stage overlay (see RecordingOverlay) is the primary indicator; here we just
    // flip the button's label between Record and Stop and re-apply its inline icon.
    if (this.recordBtn) this.recordBtn.title = this.recordTitle();
    this.applyIcons();
  }

  /** Label for the record button: "⏹ Stop recording" while recording, else
   *  "🎬 Record (.<fmt>)" for the chosen container. */
  private recordTitle(): string {
    return this.state.recording ? "⏹ Stop recording" : `🎬 Record (.${this.state.recordFormat})`;
  }

  /** Under the record button: when a seamless loop is set, the recording auto-stops after exactly
   *  one loop (see main.ts onToggleRecord). Surface that cap; hide it when looping is off (records
   *  until Stop). Format-independent: the cap applies to WebM/MP4/GIF/WebP alike. */
  private refreshRecordCapHint(): void {
    const hint = this.recordCapHint;
    if (!hint) return;
    const loop = this.config.loopSeconds ?? 0;
    if (loop > 0) {
      const s = String(Math.round(loop * 10) / 10);
      hint.textContent = `⏱ Auto-stops after ${s}s (one loop)`;
      hint.hidden = false;
    } else {
      hint.hidden = true;
    }
  }

  /** Wrap Tweakpane rows in a labelled, bordered box. `inline` rows share one flex line; any
   *  `stacked` rows (e.g. a conditional slider) go full-width beneath it. Used for the image
   *  and recording export groups. */
  private groupRows(caption: string, inline: HTMLElement[], stacked: HTMLElement[] = []): void {
    const anchor = inline[0] ?? stacked[0];
    if (!anchor) return;
    const box = document.createElement("div");
    box.className = "wv-ctl-group";
    const cap = document.createElement("div");
    cap.className = "wv-ctl-cap";
    cap.textContent = caption;
    anchor.parentElement?.insertBefore(box, anchor);
    box.appendChild(cap);
    if (inline.length > 0) {
      const line = document.createElement("div");
      line.className = "wv-ctl-row";
      for (const row of inline) line.appendChild(row);
      box.appendChild(line);
    }
    for (const row of stacked) box.appendChild(row);
  }

  refreshOutputSize(): void {
    this.syncingOutput = true;
    try {
      this.pane.refresh();
    } finally {
      this.syncingOutput = false;
    }
    this.updateOutputWarning();
  }

  private updateOutputWarning(): void {
    const outputSize = this.hooks.exportSize;
    const warning = this.container.querySelector<HTMLElement>(".wv-output-warning");
    if (!outputSize || !warning) return;
    const gpuWarning = exportGpuWarning(outputSize.width, outputSize.height);
    warning.hidden = !gpuWarning;
    warning.textContent = gpuWarning ? `⚠ ${gpuWarning.detail}` : "";
  }

  disposeEditor(): void {
    // Any open control-hint tooltip is anchored to DOM we're about to tear down.
    hideControlHint();
    for (const e of this.waveGradientEditors) e.destroy();
    this.waveGradientEditors = [];
    for (const e of this.waveMeshEditors) e.destroy();
    this.waveMeshEditors = [];
    for (const d of this.wavePaletteDropdowns) d.destroy();
    this.wavePaletteDropdowns = [];
    this.backgroundGradientEditor?.destroy();
    this.backgroundGradientEditor = undefined;
    this.backgroundMeshEditor?.destroy();
    this.backgroundMeshEditor = undefined;
    this.backgroundGradientDropdown?.destroy();
    this.backgroundGradientDropdown = undefined;
    this.backgroundImageDropdown?.destroy();
    this.backgroundImageDropdown = undefined;
    this.presetDropdown?.destroy();
    this.presetDropdown = undefined;
  }

  dispose(): void {
    window.removeEventListener("keydown", this.onKeyDown);
    this.teardownPanel();
  }

  /** Remove one wave. Editing modes point at a wave by INDEX, so anything pointing past the hole
   *  has to be let go of before the array shifts under it — leaving editing entirely is the honest
   *  version of that, and cheaper than trying to re-point a gizmo mid-delete. */
  deleteWave(index: number): void {
    const waves = this.config.waves;
    if (waves.length <= 1 || index < 0 || index >= waves.length) return;
    void this.renderer.leaveEditing();
    waves.splice(index, 1);
    this.config.waveCount = waves.length;
    this.focusedWave = null;
    this.rebuildWaves();
  }

  private rebuildWaves = (): void => {
    resizeWaves(this.config);
    this.renderer.rebuild();
    this.hooks.onEdit?.(); // add/remove wave is a structural edit — record it (skips `refresh`)
    this.scheduleRebuild();
  };

  /** "Output" folder: export size/preset + GPU warning, image export, recording, embed export. */
  private buildOutputFolder(pane: Pane, mkFolder: MkFolder): void {
    const outputSize = this.hooks.exportSize;
    if (!outputSize) return;
    const output = mkFolder("Output", true);
    const warning = document.createElement("div");
    warning.className = "wv-output-warning";
    warning.setAttribute("role", "status");
    const formatOptions: Record<string, string> = { Custom: CUSTOM_EXPORT_PRESET };
    for (const [id, preset] of Object.entries(EXPORT_PRESETS)) {
      const gpuWarning = exportGpuWarning(preset.width, preset.height);
      const gpuLabel = gpuWarning ? ` · ⚠ ${gpuWarning.short}` : "";
      formatOptions[`${preset.label} · ${preset.width}×${preset.height}${gpuLabel}`] = id;
    }
    const sizeBinding = output
      .addBinding(outputSize, "preset", { label: "size", options: formatOptions })
      .on("change", (ev) => {
        if (this.syncingOutput) return;
        this.syncingOutput = true;
        try {
          applyExportPreset(outputSize, String(ev.value));
          pane.refresh();
        } finally {
          this.syncingOutput = false;
        }
        this.updateOutputWarning();
        this.hooks.onExportSizeChange?.();
      });
    const lockBinding = output
      .addBinding(outputSize, "lockAspectRatio", { label: "lock ratio" })
      .on("change", (ev) => {
        if (this.syncingOutput) return;
        outputSize.lockAspectRatio = Boolean(ev.value);
        if (outputSize.lockAspectRatio) captureExportAspectRatio(outputSize);
      });
    const setCustomSize = (dimension: "width" | "height", last: boolean): void => {
      if (this.syncingOutput) return;
      applyCustomExportDimension(outputSize, dimension, outputSize[dimension]);
      this.syncingOutput = true;
      try {
        pane.refresh();
      } finally {
        this.syncingOutput = false;
      }
      if (!last) return;
      this.updateOutputWarning();
      this.hooks.onExportSizeChange?.();
    };
    const widthBinding = output
      .addBinding(outputSize, "width", { min: 64, max: 8192, step: 1, label: "width px" })
      .on("change", (ev) => setCustomSize("width", ev.last));
    const heightBinding = output
      .addBinding(outputSize, "height", { min: 64, max: 8192, step: 1, label: "height px" })
      .on("change", (ev) => setCustomSize("height", ev.last));
    sepAfter(heightBinding);
    // Reveal the export-area readout while any size control is hovered or focused, so the size
    // shows live as you adjust it (a short leave-delay avoids flicker moving between the rows).
    let sizeHideTimer = 0;
    const activateSize = (): void => {
      window.clearTimeout(sizeHideTimer);
      this.hooks.onSizeControlsActive?.(true);
    };
    const deactivateSize = (): void => {
      window.clearTimeout(sizeHideTimer);
      sizeHideTimer = window.setTimeout(() => this.hooks.onSizeControlsActive?.(false), 120);
    };
    for (const bind of [sizeBinding, lockBinding, widthBinding, heightBinding]) {
      bind.element.addEventListener("pointerenter", activateSize);
      bind.element.addEventListener("pointerleave", deactivateSize);
      bind.element.addEventListener("focusin", activateSize);
      bind.element.addEventListener("focusout", deactivateSize);
    }
    const outputContent =
      (output.element.querySelector(".tp-fldv_c") as HTMLElement | null) ?? output.element;
    outputContent.appendChild(warning);
    this.updateOutputWarning();
    const imageOptions: Record<string, ImageFormat> = {};
    for (const [format, definition] of Object.entries(IMAGE_FORMATS) as Array<
      [ImageFormat, (typeof IMAGE_FORMATS)[ImageFormat]]
    >) {
      if (canExportImageFormat(format)) imageOptions[definition.label] = format;
    }
    // Fall back if the preferred default (WebP) can't be encoded here (e.g. older Safari).
    if (!Object.values(imageOptions).includes(this.state.imageFormat)) {
      this.state.imageFormat = Object.values(imageOptions)[0] ?? "png";
    }
    const imageFormatBinding = output.addBinding(this.state, "imageFormat", {
      label: "format",
      options: imageOptions,
    });
    const imageQualityBinding = output.addBinding(this.state, "imageQuality", {
      label: "quality",
      min: 0.1,
      max: 1,
      step: 0.01,
    });
    const exportImageBtn = output.addButton({ title: "📷 Export image (.png)" });
    const refreshImageControls = (): void => {
      const definition = IMAGE_FORMATS[this.state.imageFormat];
      imageQualityBinding.hidden = !definition.lossy;
      exportImageBtn.title = `📷 Export image (.${definition.extension})`;
      this.applyIcons();
    };
    imageFormatBinding.on("change", refreshImageControls);
    exportImageBtn.on("click", () =>
      this.flashAction(exportImageBtn.element, "Exported", () =>
        this.hooks.onExportImage?.(this.state.imageFormat, this.state.imageQuality),
      ),
    );
    refreshImageControls();
    // Boxed like the recording group: format + Export on one line, the (lossy-only) quality
    // slider stacked beneath.
    this.groupRows(
      "IMAGE",
      [imageFormatBinding.element, exportImageBtn.element],
      [imageQualityBinding.element],
    );
    // Recording controls, boxed into one group. Format picker: WebM always; MP4 if the browser
    // can record it (Chromium/Safari — Firefox is WebM-only); GIF always; animated WebP wherever a
    // still WebP encodes (we mux those ourselves). Falls back to WebM if a MediaRecorder fails.
    const videoOptions: Record<string, string> = { WebM: "webm" };
    if (canRecordFormat("mp4")) videoOptions["MP4"] = "mp4";
    videoOptions["GIF"] = "gif";
    if (canRecordWebpAnimation()) videoOptions["Animated WebP"] = "webp";
    // Fall back to WebM if the preferred default (MP4) isn't recordable here (e.g. Firefox).
    if (!Object.values(videoOptions).includes(this.state.recordFormat)) {
      this.state.recordFormat = "webm";
    }
    // Quality slider applies to animated WebP only (WebM/MP4 use a fixed bitrate; GIF is indexed).
    const recordQualityBinding = output.addBinding(this.state, "webpQuality", {
      label: "quality",
      min: 0.1,
      max: 1,
      step: 0.01,
    });
    // Under the record row: surface the loop auto-stop cap (see main.ts onToggleRecord).
    this.recordCapHint = document.createElement("div");
    this.recordCapHint.className = "wv-ctl-hint";
    const refreshRecordControls = (): void => {
      recordQualityBinding.hidden = this.state.recordFormat !== "webp";
      this.refreshRecordCapHint();
      if (this.recordBtn && !this.state.recording) {
        this.recordBtn.title = this.recordTitle();
        this.applyIcons();
      }
    };
    const formatBinding = output
      .addBinding(this.state, "recordFormat", { label: "format", options: videoOptions })
      .on("change", refreshRecordControls);
    this.recordBtn = output.addButton({ title: this.recordTitle() });
    this.recordBtn.on("click", () =>
      this.hooks.onToggleRecord?.(this.state.recordFormat, this.state.webpQuality),
    );
    refreshRecordControls();
    this.groupRows(
      "RECORD",
      [formatBinding.element, this.recordBtn.element],
      [recordQualityBinding.element, this.recordCapHint],
    );
    // Standalone HTML page export goes last: image, then video, then embed, then code snippets.
    const embedBtn = output.addButton({ title: "🔗 Export embed (.html)" });
    embedBtn.on("click", () =>
      this.flashAction(embedBtn.element, "Saved", () => this.hooks.onExportEmbed?.()),
    );
    output.addButton({ title: "⟨⟩ Export code…" }).on("click", () => this.hooks.onExportCode?.());
    const wallpaperBtn = output.addButton({ title: "🖼 Wallpaper folder (.zip)" });
    wallpaperBtn.on("click", () =>
      this.flashAction(wallpaperBtn.element, "Saved", () => this.hooks.onExportWallpaper?.()),
    );
  }

  /** Run a button's action, flashing ✓ on success / ✕ on failure ON that button; the error is
   *  re-thrown so the global handler still surfaces the details. */
  private async flashAction(el: HTMLElement, okLabel: string, run: () => unknown): Promise<void> {
    try {
      await run();
      flashButtonSuccess(el, okLabel);
    } catch (e) {
      flashButtonError(el, "Failed");
      throw e;
    }
  }

  /** "Actions" folder: randomize/reset/save/load/share + the renderer-backend picker. */
  private buildActionsFolder(mkFolder: MkFolder): void {
    const actions = mkFolder("Actions", true);
    // Give "Tasteful Randomize" an animated gradient border so newcomers immediately spot the
    // quickest way to see what the tool can do (styles injected once — see RANDOMIZE_ALL_CSS).
    injectStyleOnce("wv-randomize-all-style", RANDOMIZE_ALL_CSS);
    const randomizeAll = actions.addButton({ title: "🎲 Tasteful Randomize" });
    randomizeAll.on("click", () => this.hooks.onRandomize?.());
    randomizeAll.element.classList.add("wv-randomize-all");
    actions.addButton({ title: "🔄 Reset to default" }).on("click", () => this.hooks.onReset?.());
    actions.addButton({ title: "✏️ Edit config…" }).on("click", () => this.hooks.onEditConfig?.());
    const saveBtn = actions.addButton({ title: "💾 Save state (.json)" });
    saveBtn.on("click", () =>
      this.flashAction(saveBtn.element, "Saved", () => this.hooks.onExportConfig?.()),
    );
    actions
      .addButton({ title: "📂 Load state (.json)" })
      .on("click", () => this.hooks.onImportConfig?.());
    const linkBtn = actions.addButton({ title: "🔗 Copy share link" });
    linkBtn.on("click", async () => {
      const ok = await this.hooks.onCopyLink?.();
      flashButtonSuccess(linkBtn.element, ok === false ? "URL updated" : "Link copied!");
    });
    // The gallery lives at /gallery/ on the same origin (dev proxy + combined build), so a plain
    // same-origin navigation works in both. Same tab: the studio and gallery are one site.
    actions
      .addButton({ title: "🏄 Surf the gallery" })
      .on("click", () => window.location.assign("/gallery/"));
    actions
      .addButton({ title: "✨ Publish to gallery" })
      .on("click", () => this.hooks.onPublishToGallery?.());
    // Preview renderer backend (WebGL default; WebGPU = the TSL renderer, fetched lazily).
    // Switching reloads the app with the live config carried in the share-link hash — see
    // PanelHooks.onBackendChange — so the dropdown only ever shows the boot-time value.
    const rendererChoice = { backend: this.hooks.backend ?? "webgl" };
    actions
      .addBinding(rendererChoice, "backend", {
        label: "renderer",
        options: { WebGL: "webgl", "WebGPU (TSL)": "webgpu" },
      })
      .on("change", (ev) => this.hooks.onBackendChange?.(ev.value as "webgl" | "webgpu"));
  }

  /** "Global" folder: preset picker, quality/DPR, playback, post fx, mirror. */
  private buildGlobalFolder(
    mkFolder: MkFolder,
    randomBtn: RandomBtn,
    cfg: StudioConfig,
    refresh: () => void,
  ): void {
    const g = mkFolder("Global", true);
    // Presets are whole-scene ("global") configs (colour, transform, twist, displacement AND
    // the matched per-section camera). "randomize" leads the folder; the preset picker sits
    // right below it, under a clear "PRESET" caption. It's a custom dropdown with a wave-shape
    // THUMBNAIL per preset (the configs mostly share the hero palette, so only the shape
    // distinguishes them). selectedId reflects the active preset; a manual edit flips it to
    // "—" (Custom). Thumbnails fill in async (see refreshPresetThumbs).
    randomBtn(g, randomizeGlobal, () => this.renderer.resize());
    const gContent = (g.element.querySelector(".tp-fldv_c") as HTMLElement | null) ?? g.element;
    const randomizeEl = gContent.lastElementChild; // the randomize button just added
    const presetCap = document.createElement("div");
    presetCap.className = "wv-ctl-cap wv-picker-cap";
    presetCap.textContent = "PRESET";
    const presetNames = Object.keys(this.hooks.presetOptions ?? {}).filter((n) => n !== "—");
    this.presetDropdown = new PaletteDropdown(gContent, {
      rootClass: "wv-pd-big",
      options: presetNames.map((n) => ({ id: n, label: n, group: "Presets" })),
      thumbFor: (id) => getPresetThumb(id),
      selectedId: () => (this.selectedPreset === "—" ? null : this.selectedPreset),
      customLabel: () => (this.selectedPreset === "—" ? "Custom (edited)" : null),
      onSelect: (id) => this.hooks.onPreset?.(id),
    });
    // Structural changes rebuild geometry — only act on the FINAL value of a drag (ev.last),
    // never on every intermediate event, or the rapid rebuilds of the heavy geometry can
    // overwhelm the WebGL context. (waveCount lives in the Waves section below.)
    g.addBinding(cfg, "quality", { min: 0.25, max: 2, step: 0.05 }).on("change", (ev) => {
      if (ev.last) this.renderer.rebuild();
      this.hooks.onEdit?.(); // structural handler skips `refresh`, so record here
    });
    sepAfter(
      g.addBinding(cfg, "dprMax", { min: 0.5, max: 2, step: 0.5 }).on("change", (ev) => {
        if (ev.last) this.renderer.resize();
        this.hooks.onEdit?.();
      }),
    );
    g.addBinding(cfg, "paused").on("change", () => this.renderer.refreshPlayback());
    // Noise phase — scrub the animation to pick a still frame.
    g.addBinding(cfg, "timeOffset", { min: 0, max: 60, step: 0.5, label: "noise phase" }).on(
      "change",
      refresh,
    );
    // Seamless loop — 0 = off (linear drift). >0 maps the motion onto a circle in noise space so
    // it repeats exactly every N seconds; recording auto-stops after one loop (see onToggleRecord).
    // Crossing 0 recompiles the vertex program (LOOP_MOTION); it orbits rather than drifts, so the
    // motion character differs — that's the trade-off for a clean loop.
    sepAfter(
      g
        .addBinding(cfg, "loopSeconds", { min: 0, max: 30, step: 0.5, label: "loop (s, 0=off)" })
        .on("change", () => {
          refresh();
          this.refreshRecordCapHint(); // keep the record-cap hint in sync with the loop length
        }),
    );
    // Whole-composition mirror (scene-level world-space flip).
    g.addButton({ title: "↔ mirror / flip horizontal" }).on("click", () => {
      cfg.mirrorH = !cfg.mirrorH;
      refresh();
    });
    g.addButton({ title: "↕ mirror / flip vertical" }).on("click", () => {
      cfg.mirrorV = !cfg.mirrorV;
      refresh();
    });
    // Tweakpane appends each blade after the previous one, which pushes trailing custom nodes to
    // the bottom of the folder — so re-seat the "PRESET" caption + picker right after the
    // randomize button now that the Global blades are all in place.
    const afterRandomize = randomizeEl?.nextElementSibling ?? null;
    gContent.insertBefore(presetCap, afterRandomize);
    gContent.insertBefore(this.presetDropdown.element, afterRandomize);
  }

  /** "Post FX" folder: the scene-wide post-processing effects, all sliders visible. They're
   *  ShaderPasses over the composited frame of ALL waves (tDiffuse), so they're scene-level, not
   *  per-wave. Each effect's first slider is its gate: 0 = off (removes the pass entirely). */
  private buildPostFxFolder(
    mkFolder: MkFolder,
    randomBtn: RandomBtn,
    cfg: StudioConfig,
    refresh: () => void,
  ): void {
    const fx = mkFolder("Post FX", true);
    randomBtn(fx, randomizePostFx);
    // A thin rule after a slider separates one effect's knobs from the next group's.
    // Base finish — the always-on grain/blur pass over the whole composite (scene-level, shared
    // by all waves), then bloom (UnrealBloomPass; 0 disables the pass entirely — no cost/pixel
    // change; radius & threshold only bite once strength > 0).
    fx.addBinding(cfg, "grain", { min: 0, max: 3, step: 0.01 }).on("change", refresh);
    fx.addBinding(cfg, "blur", { min: 0, max: 0.3, step: 0.005 }).on("change", refresh);
    sepAfter(
      fx
        .addBinding(cfg, "blurSamples", { min: 1, max: 16, step: 1, label: "blur samples" })
        .on("change", refresh),
    );
    fx.addBinding(cfg, "bloomStrength", { min: 0, max: 3, step: 0.01, label: "bloom" }).on(
      "change",
      refresh,
    );
    fx.addBinding(cfg, "bloomRadius", { min: 0, max: 1, step: 0.01, label: "bloom radius" }).on(
      "change",
      refresh,
    );
    sepAfter(
      fx
        .addBinding(cfg, "bloomThreshold", {
          min: 0,
          max: 1,
          step: 0.01,
          label: "bloom threshold",
        })
        .on("change", refresh),
    );
    // Dither (← paper's image-dithering)
    fx.addBinding(cfg, "dither", { min: 0, max: 1, step: 0.01, label: "dither" }).on(
      "change",
      refresh,
    );
    fx.addBinding(cfg, "ditherScale", { min: 1, max: 8, step: 1, label: "dither px" }).on(
      "change",
      refresh,
    );
    sepAfter(
      fx
        .addBinding(cfg, "ditherSteps", { min: 2, max: 8, step: 1, label: "dither steps" })
        .on("change", refresh),
    );
    // Halftone (← paper's halftone-dots)
    fx.addBinding(cfg, "halftone", { min: 0, max: 1, step: 0.01, label: "halftone" }).on(
      "change",
      refresh,
    );
    fx.addBinding(cfg, "halftoneCell", { min: 2, max: 16, step: 0.5, label: "halftone cell" }).on(
      "change",
      refresh,
    );
    sepAfter(
      fx
        .addBinding(cfg, "halftoneAngle", {
          min: 0,
          max: 1.57,
          step: 0.01,
          label: "halftone angle",
        })
        .on("change", refresh),
    );
    // CMYK halftone
    fx.addBinding(cfg, "halftoneCmyk", { min: 0, max: 1, step: 0.01, label: "cmyk halftone" }).on(
      "change",
      refresh,
    );
    sepAfter(
      fx
        .addBinding(cfg, "halftoneCmykCell", { min: 2, max: 16, step: 0.5, label: "cmyk cell" })
        .on("change", refresh),
    );
    // Heatmap
    sepAfter(
      fx
        .addBinding(cfg, "heatmap", { min: 0, max: 1, step: 0.01, label: "heatmap" })
        .on("change", refresh),
    );
    // Paper texture
    fx.addBinding(cfg, "paperTexture", { min: 0, max: 1, step: 0.01, label: "paper texture" }).on(
      "change",
      refresh,
    );
    sepAfter(
      fx
        .addBinding(cfg, "paperTextureScale", { min: 0.5, max: 6, step: 0.5, label: "paper scale" })
        .on("change", refresh),
    );
    // Inner light — volumetric light streaks scattered from the bright wave (last group, no rule)
    fx.addBinding(cfg, "innerLight", { min: 0, max: 1, step: 0.01, label: "inner light" }).on(
      "change",
      refresh,
    );
    fx.addBinding(cfg, "innerLightDensity", {
      min: 0.1,
      max: 1,
      step: 0.01,
      label: "light spread",
    }).on("change", refresh);
    fx.addBinding(cfg, "innerLightDecay", {
      min: 0.8,
      max: 0.99,
      step: 0.005,
      label: "light decay",
    }).on("change", refresh);
    fx.addBinding(cfg, "innerLightX", { min: 0, max: 1, step: 0.01, label: "light x" }).on(
      "change",
      refresh,
    );
    fx.addBinding(cfg, "innerLightY", { min: 0, max: 1, step: 0.01, label: "light y" }).on(
      "change",
      refresh,
    );
  }

  /** "Background" folder: solid colour, editable gradient, built-in map, or uploaded media. */

  private buildBackgroundFolder(
    pane: Pane,
    mkFolder: MkFolder,
    randomBtn: RandomBtn,
    cfg: StudioConfig,
    refresh: () => void,
  ): void {
    const bgF = mkFolder("Background", true);
    randomBtn(bgF, randomizeBackground, () => {
      this.backgroundGradientEditor?.refresh();
      this.backgroundMeshEditor?.refresh();
      updateBackgroundControls();
    });
    bgF.addBinding(cfg, "transparentBackground", { label: "transparent" }).on("change", refresh);
    bgF
      .addBinding(cfg, "backgroundMode", {
        label: "fill",
        options: { "Solid color": "color", Gradient: "gradient", "Image / video": "image" },
      })
      .on("change", () => {
        updateBackgroundControls();
        refresh();
      });
    const bBackgroundColor = bgF
      .addBinding(cfg, "background", { view: "color", label: "color / matte" })
      .on("change", refresh);
    const bBackgroundGradientType = bgF
      .addBinding(cfg, "backgroundGradientType", {
        label: "type",
        options: { Linear: "linear", Radial: "radial", Conic: "conic", Mesh: "mesh" },
      })
      .on("change", () => {
        updateBackgroundControls();
        refresh();
      });
    const bBackgroundGradientAngle = bgF
      .addBinding(cfg, "backgroundGradientAngle", {
        label: "angle°",
        min: 0,
        max: 360,
        step: 1,
      })
      .on("change", refresh);
    const bBackgroundMeshSoftness = bgF
      .addBinding(cfg, "backgroundMeshSoftness", {
        label: "mesh softness",
        min: 0,
        max: 1,
        step: 0.01,
      })
      .on("change", () => {
        this.backgroundMeshEditor?.refresh();
        refresh();
      });
    const bgContent =
      (bgF.element.querySelector(".tp-fldv_c") as HTMLElement | null) ?? bgF.element;

    const backgroundGradientOptions: PaletteOption[] = [];
    for (const [id, def] of Object.entries(PALETTE_MAPS))
      if (def.kind === "gradient")
        backgroundGradientOptions.push({ id, label: def.label, group: "Gradient presets" });
    backgroundGradientOptions.push({ id: "stops", label: "Custom stops", group: "Editable" });
    this.backgroundGradientDropdown = new PaletteDropdown(bgContent, {
      options: backgroundGradientOptions,
      thumbFor: (id) =>
        id === "stops"
          ? buildPaletteCanvas({
              stops: cfg.backgroundPalette,
              edgeColor: cfg.background,
              edgeAmount: 0,
            })
          : paletteMapCanvas(PALETTE_MAPS[id]),
      selectedId: () => cfg.backgroundGradientSource,
      customLabel: () => null,
      onSelect: (id) => {
        cfg.backgroundGradientSource = id;
        updateBackgroundControls();
        refresh();
      },
    });
    bgContent.insertBefore(
      this.backgroundGradientDropdown.element,
      bBackgroundGradientType.element,
    );
    this.backgroundGradientEditor = new GradientEditor(bgContent, () => cfg.backgroundPalette, {
      onChange: refresh,
      max: MAX_COLORS,
    });
    bgContent.insertBefore(this.backgroundGradientEditor.element, bBackgroundGradientType.element);
    this.backgroundMeshEditor = new MeshGradientEditor(
      bgContent,
      () => cfg.backgroundMeshPoints,
      () => cfg.backgroundMeshSoftness,
      { onChange: refresh, max: MAX_MESH_POINTS },
    );
    bgContent.insertBefore(this.backgroundMeshEditor.element, bBackgroundGradientType.element);

    const backgroundImageOptions: PaletteOption[] = [
      { id: "hero", label: "Hero", group: "Image maps" },
    ];
    for (const [id, def] of Object.entries(PALETTE_MAPS))
      if (def.kind === "image")
        backgroundImageOptions.push({ id, label: def.label, group: "Image maps" });
    this.backgroundImageDropdown = new PaletteDropdown(bgContent, {
      options: backgroundImageOptions,
      thumbFor: (id) =>
        id === "hero" ? buildHeroPaletteCanvas() : paletteMapCanvas(PALETTE_MAPS[id]),
      selectedId: () =>
        cfg.backgroundVideoUrl || cfg.backgroundImageUrl ? null : cfg.backgroundImageSource,
      customLabel: () =>
        cfg.backgroundVideoUrl ? "Custom video" : cfg.backgroundImageUrl ? "Custom image" : null,
      onSelect: (id) => {
        cfg.backgroundImageSource = id;
        cfg.backgroundImageUrl = undefined;
        cfg.backgroundVideoUrl = undefined;
        updateBackgroundControls();
        refresh();
      },
    });
    const bBackgroundFit = bgF
      .addBinding(cfg, "backgroundImageFit", {
        label: "fit",
        options: { Cover: "cover", Contain: "contain", Stretch: "stretch" },
      })
      .on("change", refresh);
    const bBackgroundZoom = bgF
      .addBinding(cfg, "backgroundImageZoom", {
        label: "zoom",
        min: 0.1,
        max: 8,
        step: 0.01,
      })
      .on("change", refresh);
    const bBackgroundPositionX = bgF
      .addBinding(cfg.backgroundImagePosition, "x", {
        label: "position X %",
        min: -100,
        max: 100,
        step: 1,
      })
      .on("change", refresh);
    const bBackgroundPositionY = bgF
      .addBinding(cfg.backgroundImagePosition, "y", {
        label: "position Y %",
        min: -100,
        max: 100,
        step: 1,
      })
      .on("change", refresh);
    const resetBackgroundFramingBtn = bgF
      .addButton({ title: "⟲ reset media framing" })
      .on("click", () => {
        cfg.backgroundImageFit = "cover";
        cfg.backgroundImageZoom = 1;
        cfg.backgroundImagePosition.x = 0;
        cfg.backgroundImagePosition.y = 0;
        pane.refresh();
        refresh();
      });
    const loadBackgroundImageBtn = bgF
      .addButton({ title: "📂 load background image / video…" })
      .on("click", () =>
        pickMediaDataUrl((url, kind) => {
          cfg.backgroundImageUrl = kind === "image" ? url : undefined;
          cfg.backgroundVideoUrl = kind === "video" ? url : undefined;
          updateBackgroundControls();
          refresh();
        }),
      );

    const updateBackgroundControls = (): void => {
      const gradient = cfg.backgroundMode === "gradient";
      const image = cfg.backgroundMode === "image";
      const mesh = gradient && cfg.backgroundGradientType === "mesh";
      bBackgroundColor.hidden = gradient;
      bBackgroundGradientType.hidden = !gradient;
      bBackgroundGradientAngle.hidden =
        !gradient || mesh || cfg.backgroundGradientType === "radial";
      bBackgroundMeshSoftness.hidden = !mesh;
      bBackgroundFit.hidden = !image;
      bBackgroundZoom.hidden = !image;
      bBackgroundPositionX.hidden = !image;
      bBackgroundPositionY.hidden = !image;
      resetBackgroundFramingBtn.hidden = !image;
      loadBackgroundImageBtn.hidden = !image;
      // Stops dropdown + editor drive linear/radial/conic; the mesh editor drives "mesh".
      if (this.backgroundGradientDropdown)
        this.backgroundGradientDropdown.element.hidden = !gradient || mesh;
      this.backgroundGradientEditor?.setVisible(gradient && !mesh);
      this.backgroundGradientEditor?.setEnabled(cfg.backgroundGradientSource === "stops");
      this.backgroundMeshEditor?.setVisible(mesh);
      if (this.backgroundImageDropdown) this.backgroundImageDropdown.element.hidden = !image;
      this.backgroundGradientDropdown?.refresh();
      this.backgroundImageDropdown?.refresh();
      this.backgroundMeshEditor?.refresh();
    };
    updateBackgroundControls();
  }

  /** "Camera" folder: orbit-style controls, two-way synced with mouse drag/zoom/pan. */
  private buildCameraFolder(mkFolder: MkFolder, cfg: StudioConfig): FolderApi {
    const camF = mkFolder("Camera", true);
    const camP = this.camP;
    // Lead the section with the rig-minimap toggle (studio aid: a corner inset showing the
    // camera + lights).
    sepAfter(
      camF.addBinding(cfg, "showCameraRig", { label: "rig minimap" }).on("change", () => {
        this.renderer.setCameraRig(cfg.showCameraRig);
      }),
    );
    this.renderer.setCameraRig(cfg.showCameraRig);
    const onOrbit = (): void => {
      if (!this.camSyncing)
        this.renderer.setCameraOrbit(camP.azimuth, camP.elevation, camP.distance);
    };
    const onPan = (): void => {
      if (!this.camSyncing) this.renderer.setCameraTarget(camP.panX, camP.panY);
    };
    camF
      .addBinding(camP, "azimuth", { min: -180, max: 180, step: 1, label: "azimuth°" })
      .on("change", onOrbit);
    camF
      .addBinding(camP, "elevation", { min: -89, max: 89, step: 1, label: "elevation°" })
      .on("change", onOrbit);
    // Orthographic framing: zoom (no fov/distance).
    camF
      .addBinding(camP, "zoom", { min: 0.1, max: 6, step: 0.05, label: "zoom" })
      .on("change", () => {
        if (!this.camSyncing) this.renderer.setZoom(camP.zoom);
      });
    // How the authored 16:9 frame reconciles with a canvas of another aspect. "cover" is the hero
    // look but binds on HEIGHT once the canvas is narrower than 16:9, so a portrait phone shows a
    // zoomed sliver; "min visible W" is the dial back out of that crop (0 = off, 1 = full width).
    // Resize the preview frame narrow to author against it.
    camF
      .addBinding(cfg, "cameraFit", {
        label: "fit",
        options: { Cover: "cover", Contain: "contain", Width: "width", Height: "height" },
      })
      .on("change", () => this.renderer.refreshFraming());
    sepAfter(
      camF
        .addBinding(cfg, "cameraMinVisibleWidth", {
          label: "min visible W",
          min: 0,
          max: 1,
          step: 0.05,
        })
        .on("change", () => this.renderer.refreshFraming()),
    );
    camF
      .addBinding(camP, "panX", { min: -2000, max: 2000, step: 10, label: "pan X" })
      .on("change", onPan);
    sepAfter(
      camF
        .addBinding(camP, "panY", { min: -2000, max: 2000, step: 10, label: "pan Y" })
        .on("change", onPan),
    );
    camF.addButton({ title: "Fit to screen" }).on("click", () => this.renderer.fitToView());
    camF.addButton({ title: "Reset camera" }).on("click", () => this.renderer.resetView());
    return camF;
  }

  /** "Lights" folder: ambient, drag-in-3D toggle, per-light controls, add/remove. */
  private buildLightsFolder(
    mkFolder: MkFolder,
    randomBtn: RandomBtn,
    vec: VecRows,
    cfg: StudioConfig,
    refresh: () => void,
  ): void {
    const lightsF = mkFolder("Lights", true);
    randomBtn(lightsF, randomizeLights);
    lightsF.addBinding(cfg, "ambient", { min: 0, max: 1, step: 0.01 }).on("change", refresh);
    const editProxy = { edit: this.renderer.isLightEditMode() };
    lightsF
      .addBinding(editProxy, "edit", { label: "drag lights in 3D" })
      .on("change", async (ev) => {
        const on = Boolean(ev.value);
        // Nothing to drag without a light — add one (out where it's visible) so the
        // gizmo has a handle, then rebuild to reveal its controls.
        if (on && cfg.lights.length === 0) {
          cfg.lights.push(createLight({ ...DEFAULT_LIGHT_POSITION }, 1));
          refresh();
        }
        await this.renderer.setLightEditMode(on);
        // Rebuild so the added light's controls appear and the "drag waves in 3D" toggle clears
        // (the two modes are mutually exclusive).
        this.scheduleRebuild();
      });
    cfg.lights.forEach((light, i) => {
      const sub = lightsF.addFolder({ title: `Light ${i + 1}`, expanded: i === 0 });
      vec(sub, light.position, "pos", { min: -3000, max: 3000, step: 25 });
      sub.addBinding(light, "color", { view: "color", label: "color" }).on("change", refresh);
      sub.addBinding(light, "intensity", { min: 0, max: 4, step: 0.01 }).on("change", refresh);
      // Absent means unlimited and stays absent in the JSON (0 is unlimited too), so the knob edits
      // a seeded proxy and writes back only a reach that was set — the glass knobs' pattern.
      const spreadProxy = { spread: light.spread ?? 0 };
      sub
        .addBinding(spreadProxy, "spread", {
          min: 0,
          max: 3000,
          step: 25,
          label: "spread (0 = unlimited)",
        })
        .on("change", () => {
          if (spreadProxy.spread > 0) light.spread = spreadProxy.spread;
          else delete light.spread;
          refresh();
        });
      if (cfg.lights.length > 1) {
        sub.addButton({ title: "remove this light" }).on("click", () => {
          cfg.lights.splice(i, 1);
          refresh();
          this.scheduleRebuild();
        });
      }
    });
    if (cfg.lights.length < MAX_LIGHTS) {
      lightsF.addButton({ title: "+ add light" }).on("click", () => {
        cfg.lights.push(createLight({ x: -800, y: 600, z: 900 }, 0.7));
        refresh();
        this.scheduleRebuild();
      });
    }
  }

  /** Shared interaction INPUTS (one cursor + scroll) + scene-param bindings + the studio-only scroll
   *  preview. Collapsed; per-WAVE effects (hover / click / bindings) live in each wave's folder. The
   *  block is written only when a control is set, so untouched presets stay byte-identical. */
  private buildSceneInteractionFolder(
    mkFolder: MkFolder,
    cfg: StudioConfig,
    refresh: () => void,
  ): void {
    const folder = mkFolder("Interaction", true);
    const it = cfg.interaction;
    const uiInputs = {
      radius: it?.radius ?? 0.3,
      ribbonFlow: it?.ribbonFlow ?? 0.8,
      touch: it?.touch ?? false,
    };
    // `enabled` is a developer API (the layer's master switch — not authorable here); like custom:*
    // bindings below, carry an explicit value through every rebuild instead of silently dropping it.
    const enabled = it?.enabled;
    const loaded = cfg.interaction?.bindings ?? [];
    // custom:* bindings are a developer API (not authorable here) — preserve them untouched; every
    // other binding becomes an editable slot, so any number of scene reactions round-trips.
    const preserved = loaded.filter((b) => b.source.startsWith("custom:"));
    const slots: UiSlot[] = loaded
      .filter((b) => !b.source.startsWith("custom:"))
      .map((b) => uiSlotFrom(b, "timeOffset"));

    const sync = (): void => {
      const bindings = compactSlots(slots).concat(preserved) as SceneInteractionBinding[];
      const nonDefault =
        uiInputs.touch ||
        uiInputs.radius !== 0.3 ||
        uiInputs.ribbonFlow !== 0.8 ||
        enabled !== undefined;
      if (bindings.length || nonDefault) {
        const next: NonNullable<StudioConfig["interaction"]> = {};
        if (enabled !== undefined) next.enabled = enabled;
        if (uiInputs.radius !== 0.3) next.radius = uiInputs.radius;
        if (uiInputs.ribbonFlow !== 0.8) next.ribbonFlow = uiInputs.ribbonFlow;
        if (uiInputs.touch) next.touch = true;
        if (bindings.length) next.bindings = bindings;
        cfg.interaction = next;
      } else {
        delete cfg.interaction;
      }
      refresh();
    };

    folder
      .addBinding(uiInputs, "radius", { label: "pointer radius", min: 0.05, max: 1, step: 0.01 })
      .on("change", sync);
    folder
      .addBinding(uiInputs, "ribbonFlow", { label: "ribbon flow", min: 0, max: 1, step: 0.01 })
      .on("change", sync);
    folder.addBinding(uiInputs, "touch").on("change", sync);

    const bindingsF = folder.addFolder({ title: "Scene reactions", expanded: true });
    this.renderBindingSlots(bindingsF, slots, IX_SCENE_TARGETS, "timeOffset", sync);

    // Scroll preview: the studio page never scrolls, so one slider fakes the scroll position (0 = at
    // rest, 1 = scrolled past) to author + test any `scroll` / `scrollVelocity` reaction. On a real
    // page these read the actual container scroll; this is studio-only and NEVER touches config.
    const scrollPrev = { preview: 0 };
    const previewF = folder.addFolder({ title: "Scroll preview", expanded: true });
    previewF
      .addBinding(scrollPrev, "preview", {
        label: "scroll (drag to test)",
        min: 0,
        max: 1,
        step: 0.01,
      })
      .on("change", () => this.renderer.setScrollPreview(scrollPrev.preview));
    // …or scroll for real: open a scrollable test surface over the wave (drives the same scroll input,
    // and — unlike the slider — produces real scroll velocity). The control panel stays usable while it's open.
    previewF
      .addButton({ title: "🖱 Scroll to test…" })
      .on("click", () => this.hooks.onOpenScrollTest?.());
    this.renderer.setScrollPreview(scrollPrev.preview); // apply the rest state on (re)build
  }

  /** Per-wave "Dissolve" sub-folder: the disintegration front that eats this wave away and (with a
   *  particle field) sheds the chunks as dust. Bound to a panel-local proxy, never `wave.dissolve`
   *  directly, so `sync()` writes the block only when `amount` > 0 and deletes it otherwise —
   *  absent = intact, byte-identical (the present-only idiom the Particles folder uses). */
  private buildWaveDissolveFolder(sf: FolderApi, wave: WaveConfig, refresh: () => void): FolderApi {
    const f = sf.addFolder({ title: "Dissolve", expanded: true });
    const d = wave.dissolve;
    const uiDissolve = {
      amount: d?.amount ?? 0,
      axis: (d?.axis ?? "length") as DissolveAxis,
      reverse: d?.reverse ?? false,
      band: d?.band ?? 0.35,
      scale: d?.scale ?? 90,
      blocky: d?.blocky ?? 0.6,
      dust: d?.dust ?? 1,
    };
    const sync = (): void => {
      if (uiDissolve.amount > 0) {
        wave.dissolve = {
          amount: uiDissolve.amount,
          axis: uiDissolve.axis,
          reverse: uiDissolve.reverse,
          band: uiDissolve.band,
          scale: uiDissolve.scale,
          blocky: uiDissolve.blocky,
          dust: uiDissolve.dust,
        };
      } else {
        delete wave.dissolve;
      }
      refresh();
    };
    f.addBinding(uiDissolve, "amount", { min: 0, max: 1, step: 0.01, label: "amount" }).on(
      "change",
      sync,
    );
    f.addBinding(uiDissolve, "axis", {
      label: "sweep",
      // length / width ride the ribbon's own uv; the screen axes are a straight line on the canvas,
      // which is what makes a whole STACK crumble against one edge.
      options: {
        "along length": "length",
        "across width": "width",
        "screen →": "screenX",
        "screen ↑": "screenY",
      },
    }).on("change", sync);
    f.addBinding(uiDissolve, "reverse", { label: "from far end" }).on("change", sync);
    f.addBinding(uiDissolve, "band", { min: 0.01, max: 1, step: 0.01, label: "fray width" }).on(
      "change",
      sync,
    );
    f.addBinding(uiDissolve, "scale", { min: 2, max: 400, step: 1, label: "chunk count" }).on(
      "change",
      sync,
    );
    f.addBinding(uiDissolve, "blocky", { min: 0, max: 1, step: 0.01, label: "blockiness" }).on(
      "change",
      sync,
    );
    f.addBinding(uiDissolve, "dust", { min: 0, max: 1, step: 0.01, label: "dust follows" }).on(
      "change",
      sync,
    );
    return f;
  }

  /** Per-wave "Particles" sub-folder: the dust field emitted off THIS wave's deformed surface / edge.
   *  Bound to a panel-local proxy (never `wave.particles` directly), so `sync()` writes the block only
   *  when `count` > 0 and deletes it otherwise — absent = off for this wave, byte-identical (the
   *  present-only idiom of the interaction folder). Returns the folder so buildWaveFolder can order it. */
  private buildWaveParticlesFolder(
    sf: FolderApi,
    wave: WaveConfig,
    refresh: () => void,
  ): FolderApi {
    const f = sf.addFolder({ title: "Particles", expanded: true });
    const p = wave.particles;
    const uiParticles = {
      style: "—",
      count: p?.count ?? 0,
      size: p?.size ?? 2.4,
      sizeJitter: p?.sizeJitter ?? 0,
      color: p?.color ?? "#ffd597",
      color2: p?.color2 ?? p?.color ?? "#ffd597",
      shape: (p?.shape ?? "glitter") as ParticleShape,
      blend: (p?.blend ?? "additive") as "additive" | "normal",
      twinkle: p?.twinkle ?? 0.6,
      life: p?.life ?? 6,
      speed: p?.speed ?? 1,
      edgeBias: p?.edgeBias ?? 1,
      drift: p?.drift ?? 300,
      bias: p?.bias ?? 0,
      rise: p?.rise ?? 0,
      swirl: p?.swirl ?? 0,
      wander: p?.wander ?? 0,
      pointerShove: p?.pointerShove ?? 1,
      spriteUrl: p?.spriteUrl ?? "",
      seed: p?.seed ?? 1,
    };
    const sync = (): void => {
      if (uiParticles.count > 0) {
        wave.particles = {
          count: uiParticles.count,
          size: uiParticles.size,
          sizeJitter: uiParticles.sizeJitter,
          color: uiParticles.color,
          color2: uiParticles.color2,
          shape: uiParticles.shape,
          blend: uiParticles.blend,
          twinkle: uiParticles.twinkle,
          life: uiParticles.life,
          speed: uiParticles.speed,
          seed: uiParticles.seed,
          edgeBias: uiParticles.edgeBias,
          drift: uiParticles.drift,
          bias: uiParticles.bias,
          rise: uiParticles.rise,
          swirl: uiParticles.swirl,
          wander: uiParticles.wander,
          pointerShove: uiParticles.pointerShove,
          // Absent unless actually set, so a field that never used artwork keeps a lean config.
          ...(uiParticles.spriteUrl ? { spriteUrl: uiParticles.spriteUrl } : {}),
        };
      } else {
        delete wave.particles;
      }
      refresh();
    };
    const onRelease = (ev: { last: boolean }): void => {
      if (ev.last) sync(); // count / seed / edgeBias / bias rebuild the seeded buffer (quality idiom)
    };
    // Style picker: load a named particle LOOK (PARTICLE_PRESETS — embers / snow / sparks / …) into
    // this wave's dust and reflect it in the sliders. The choice isn't persisted (no `style` on the
    // config) — it just seeds the knobs, which stay fully editable afterward, so once you touch one
    // the picker reads "Custom (edited)".
    // A thumbnail list rather than a text list: these styles differ by colour, sprite shape and
    // density, and "Embers" vs "Sparks" tells you none of that. Matches the Color & Gradient picker.
    const styleCap = document.createElement("div");
    styleCap.className = "wv-ctl-cap wv-picker-cap";
    styleCap.textContent = "PRESET STYLE";
    const styleDropdown = new PaletteDropdown(f.element, {
      options: Object.keys(PARTICLE_PRESETS).map((name) => ({
        id: name,
        label: name,
        group: "Dust styles",
      })),
      thumbFor: (id) => buildParticleStyleCanvas(PARTICLE_PRESETS[id]),
      selectedId: () => (uiParticles.style === "—" ? null : uiParticles.style),
      customLabel: () => (uiParticles.style === "—" ? "Custom (edited)" : null),
      onSelect: (id) => {
        const preset = PARTICLE_PRESETS[id];
        if (!preset) return;
        uiParticles.style = id;
        Object.assign(uiParticles, {
          count: preset.count,
          size: preset.size,
          sizeJitter: preset.sizeJitter ?? 0,
          color: preset.color ?? "#ffd597",
          color2: preset.color2 ?? preset.color ?? "#ffd597",
          shape: preset.shape ?? "glitter",
          blend: preset.blend ?? "additive",
          twinkle: preset.twinkle ?? 0,
          life: preset.life ?? 6,
          speed: preset.speed ?? 1,
          edgeBias: preset.edgeBias ?? 1,
          drift: preset.drift ?? 0,
          bias: preset.bias ?? 0,
          rise: preset.rise ?? 0,
          swirl: preset.swirl ?? 0,
          wander: preset.wander ?? 0,
          pointerShove: preset.pointerShove ?? 1,
          spriteUrl: preset.spriteUrl ?? "", // built-in looks are procedural — drop any stale artwork
          seed: preset.seed,
        });
        lastShape = uiParticles.shape;
        sync();
        updateSpritePreview();
        f.refresh(); // reflect the loaded values in the sliders
      },
    });
    f.addBinding(uiParticles, "count", { min: 0, max: 20000, step: 100, label: "dust count" }).on(
      "change",
      onRelease,
    );
    f.addBinding(uiParticles, "size", { min: 0.5, max: 40, step: 0.5, label: "dust size" }).on(
      "change",
      sync,
    );
    f.addBinding(uiParticles, "sizeJitter", {
      min: 0,
      max: 1,
      step: 0.01,
      label: "size jitter",
    }).on("change", sync);
    f.addBinding(uiParticles, "color", { view: "color", label: "dust color" }).on("change", sync);
    f.addBinding(uiParticles, "color2", { view: "color", label: "dust color 2" }).on(
      "change",
      sync,
    );
    // Picking "sprite" with no artwork yet opens the file picker straight away, so uploading is one
    // step from the shape list instead of a separate button. `lastShape` lets a cancelled picker put
    // the dropdown back where it was, rather than stranding the field on sprite-with-no-artwork.
    let lastShape: ParticleShape = uiParticles.shape;
    const applySpriteUpload = (url: string): void => {
      uiParticles.spriteUrl = url;
      uiParticles.shape = "sprite";
      // Artwork needs pixels to read. The built-in shapes are tuned for a 2-6px dot, so an upload
      // onto a default-sized field renders as an unrecognisable smudge and looks broken; lift the
      // size to something legible on first upload only (an already-large field is left alone).
      if (uiParticles.size < SPRITE_MIN_SIZE) uiParticles.size = SPRITE_MIN_SIZE;
      lastShape = "sprite";
      sync();
      updateSpritePreview();
      f.refresh(); // reflect the shape + size changes in the controls
    };
    const shapeRow = f
      .addBinding(uiParticles, "shape", {
        label: "shape",
        // Tweakpane reads this as { label: value } — the KEY is what the list shows, the VALUE is
        // what lands in the config. The five procedural shapes are spelt the same either way; the
        // sprite entry is not, so it must be written label-first or an invalid shape gets stored.
        options: {
          glitter: "glitter",
          soft: "soft",
          ring: "ring",
          star: "star",
          streak: "streak",
          square: "square",
          "sprite (upload image)": "sprite",
        },
      })
      .on("change", () => {
        if (uiParticles.shape === "sprite" && !uiParticles.spriteUrl) {
          pickImageDataUrl(applySpriteUpload, () => {
            uiParticles.shape = lastShape; // cancelled — don't strand it on sprite with no artwork
            f.refresh();
          });
          return; // sync() runs from whichever callback fires, once the outcome is known
        }
        lastShape = uiParticles.shape;
        sync();
      });
    // Compositing: additive glints can only ever brighten, so dark dust on a pale page needs plain
    // alpha instead. Sits with `shape` because the two together decide what a mote LOOKS like.
    f.addBinding(uiParticles, "blend", {
      label: "blend",
      options: { "additive (glow)": "additive", "normal (ink)": "normal" },
    }).on("change", sync);
    // The artwork slot: previews the current sprite AND is where you replace or remove it, so
    // "sprite" isn't an opaque setting (at dust size the rendered particles are far too small to
    // check what actually got uploaded). No artwork, no row.
    // The <img> src is the data: URI itself: user SVG must reach the DOM only this way (an <img>
    // sandboxes any script inside it), never through innerHTML.
    const spritePreview = document.createElement("div");
    spritePreview.className = "wv-sprite-preview";
    const spriteSwatch = document.createElement("button");
    spriteSwatch.type = "button";
    spriteSwatch.className = "wv-sprite-swatch";
    spriteSwatch.title = "Replace artwork\u2026";
    const spriteImg = document.createElement("img");
    spriteImg.alt = "";
    spriteSwatch.append(spriteImg);
    const spriteNote = document.createElement("span");
    const spriteRemove = document.createElement("button");
    spriteRemove.type = "button";
    spriteRemove.className = "wv-sprite-remove";
    spriteRemove.title = "Remove artwork";
    spriteRemove.setAttribute("aria-label", "Remove artwork");
    spriteRemove.textContent = "\u00d7"; // ×
    spritePreview.append(spriteSwatch, spriteNote, spriteRemove);
    spriteSwatch.addEventListener("click", () => pickImageDataUrl(applySpriteUpload));
    spriteRemove.addEventListener("click", () => {
      if (!uiParticles.spriteUrl) return;
      uiParticles.spriteUrl = "";
      // Nothing left to draw, so fall back to the default procedural shape rather than leaving the
      // field on "sprite" with no artwork.
      if (uiParticles.shape === "sprite") uiParticles.shape = lastShape = "glitter";
      sync();
      updateSpritePreview();
      f.refresh();
    });
    const updateSpritePreview = (): void => {
      const url = uiParticles.spriteUrl;
      spritePreview.style.display = url ? "flex" : "none";
      if (!url) {
        spriteImg.removeAttribute("src");
        return;
      }
      spriteImg.src = url;
      // Bytes of the payload that rides along in save-states and share links — the one number that
      // decides whether a wave is still publishable, so show it rather than make people guess.
      const bytes = url.length;
      spriteNote.textContent =
        bytes < 1024 ? `${bytes} B in-config` : `${(bytes / 1024).toFixed(1)} KB in-config`;
    };
    updateSpritePreview();
    f.addBinding(uiParticles, "twinkle", { min: 0, max: 1, step: 0.01, label: "twinkle" }).on(
      "change",
      sync,
    );
    f.addBinding(uiParticles, "life", { min: 0.5, max: 30, step: 0.5, label: "life (s)" }).on(
      "change",
      sync,
    );
    f.addBinding(uiParticles, "speed", { min: 0, max: 4, step: 0.05, label: "dust speed" }).on(
      "change",
      sync,
    );
    // Where the dust spawns on the wave: 0 = across the whole SURFACE, 1 = the outer rim / EDGE only.
    f.addBinding(uiParticles, "edgeBias", { min: 0, max: 1, step: 0.01, label: "edge bias" }).on(
      "change",
      onRelease,
    );
    f.addBinding(uiParticles, "drift", { min: 0, max: 800, step: 5, label: "drift" }).on(
      "change",
      sync,
    );
    // Motion: buoyant rise/fall (embers/snow), swirl around the wave, curl-noise wander (fireflies).
    f.addBinding(uiParticles, "rise", { min: -600, max: 600, step: 5, label: "rise / fall" }).on(
      "change",
      sync,
    );
    f.addBinding(uiParticles, "swirl", { min: -3, max: 3, step: 0.05, label: "swirl" }).on(
      "change",
      sync,
    );
    f.addBinding(uiParticles, "wander", { min: 0, max: 300, step: 5, label: "wander" }).on(
      "change",
      sync,
    );
    // Cursor response for dust that has already drifted off the surface. Dust still ON the surface
    // always rides the wave's own pointer displacement; this only scales the airborne shove. Inert
    // unless this wave has a hover field (Interaction folder) to shove with.
    f.addBinding(uiParticles, "pointerShove", {
      min: 0,
      max: 4,
      step: 0.05,
      label: "cursor shove",
    }).on("change", sync);
    // Skew the spawn toward one flank of the edge (−1 → one side, +1 → the other, 0 → even).
    f.addBinding(uiParticles, "bias", { min: -1, max: 1, step: 0.05, label: "flank bias" }).on(
      "change",
      onRelease,
    );
    f.addBinding(uiParticles, "seed", { min: 0, max: 999, step: 1, label: "dust seed" }).on(
      "change",
      onRelease,
    );
    // Lift the style picker + its caption to the top of the folder: PaletteDropdown appends itself
    // on construction, and Tweakpane appends each row after that, so built in place it would sink
    // to the bottom.
    const fContent = (f.element.querySelector(".tp-fldv_c") as HTMLElement | null) ?? f.element;
    fContent.insertBefore(styleDropdown.element, fContent.firstChild);
    fContent.insertBefore(styleCap, styleDropdown.element);
    // Park the artwork slot directly under the shape row. This has to happen AFTER every control is
    // added, not beside the dropdown at build time: Tweakpane APPENDS each new row to the folder, so
    // anything inserted mid-build gets left behind at the bottom as the later rows land after it.
    shapeRow.element.insertAdjacentElement("afterend", spritePreview);
    return f;
  }

  /** Per-wave interaction: how THIS wave reacts — a Hover field, Click & touch, and param Bindings
   *  (each source-selectable, including Scroll). Written to wave.interaction only when in use, so an
   *  untouched wave stays byte-identical. */
  private buildWaveInteraction(
    parent: FolderApi,
    wave: WaveConfig,
    refresh: () => void,
  ): FolderApi {
    const ix = parent.addFolder({ title: "Interaction", expanded: true });
    const h = wave.interaction?.hover;
    const uiHover = {
      agitate: h?.agitate ?? 6,
      push: h?.push ?? 0,
      wake: h?.wake ?? 0,
      thin: h?.thin ?? 0,
      hueShift: h?.hueShift ?? 0,
      lighten: h?.lighten ?? 0,
      smoothing: h?.smoothing ?? 0.12,
    };
    const uiPress = { ripple: wave.interaction?.press?.ripple ?? 8 };
    const on = { hover: !!wave.interaction?.hover, press: !!wave.interaction?.press };
    const loaded = wave.interaction?.bindings ?? [];
    // custom:* bindings are a developer API (not authorable here) — preserve them; every other
    // binding becomes an editable slot, so any number of per-wave reactions round-trips.
    const preserved = loaded.filter((b) => b.source.startsWith("custom:"));
    const slots: UiSlot[] = loaded
      .filter((b) => !b.source.startsWith("custom:"))
      .map((b) => uiSlotFrom(b, "displaceAmount"));

    const sync = (): void => {
      const bindings = compactSlots(slots).concat(preserved) as WaveInteractionBinding[];
      const next: WaveInteractionConfig = {};
      if (on.hover) next.hover = uiHover;
      if (on.press) next.press = uiPress;
      if (bindings.length) next.bindings = bindings;
      if (next.hover || next.press || next.bindings) wave.interaction = next;
      else delete wave.interaction;
      refresh();
    };

    const hoverF = ix.addFolder({ title: "Hover", expanded: true });
    hoverF.addBinding(on, "hover", { label: "enabled" }).on("change", sync);
    hoverF.addBinding(uiHover, "agitate", { min: 0, max: 15, step: 0.1 }).on("change", sync);
    hoverF
      .addBinding(uiHover, "push", {
        label: "push (± repel/attract)",
        min: -20,
        max: 20,
        step: 0.5,
      })
      .on("change", sync);
    hoverF
      .addBinding(uiHover, "wake", { label: "drag-wake", min: 0, max: 20, step: 0.5 })
      .on("change", sync);
    hoverF.addBinding(uiHover, "thin", { min: 0, max: 1, step: 0.01 }).on("change", sync);
    hoverF
      .addBinding(uiHover, "hueShift", { label: "hue shift", min: -180, max: 180, step: 1 })
      .on("change", sync);
    hoverF.addBinding(uiHover, "lighten", { min: -1, max: 1, step: 0.01 }).on("change", sync);
    hoverF.addBinding(uiHover, "smoothing", { min: 0, max: 1, step: 0.01 }).on("change", sync);

    const pressF = ix.addFolder({ title: "Click & touch", expanded: true });
    pressF.addBinding(on, "press", { label: "enabled" }).on("change", sync);
    pressF.addBinding(uiPress, "ripple", { min: 0, max: 20, step: 0.1 }).on("change", sync);

    const bindingsF = ix.addFolder({ title: "Reactions", expanded: true });
    this.renderBindingSlots(bindingsF, slots, IX_WAVE_TARGETS, "displaceAmount", sync);
    return ix; // caller slots this into the wave's sub-section order (kept last)
  }

  /** Render the reaction list into a folder: any number of slots (each removable) plus an "Add
   *  reaction" button, calling `onChange` on any edit. The everyday knobs (input → parameter → to)
   *  sit up top; `from` / smoothing hide in a collapsed "fine-tune". Reads as: "as <input> goes 0→1,
   *  drive <parameter> to <to>." `targets` is the scope's target list; `defaultTarget` seeds a new
   *  slot. Add/remove re-renders THIS folder in place (no panel rebuild), so the live `slots` array —
   *  and any half-configured slot — survives; `onChange` persists + records it for undo. */
  private renderBindingSlots(
    folder: FolderApi,
    slots: UiSlot[],
    targets: Record<string, string>,
    defaultTarget: string,
    onChange: () => void,
  ): void {
    const render = (): void => {
      // Clear the folder (dispose removes each blade from it, so keep taking the first until empty —
      // iterating a live children list while disposing would skip elements).
      while (folder.children.length > 0) folder.children[0].dispose();
      slots.forEach((slot, i) => {
        // Expand only the last (newest) reaction so a long list stays scannable.
        const bf = folder.addFolder({
          title: `Reaction ${i + 1}`,
          expanded: i === slots.length - 1,
        });
        bf.addBinding(slot, "source", { label: "input", options: IX_SOURCE_OPTIONS }).on(
          "change",
          onChange,
        );
        bf.addBinding(slot, "target", { label: "parameter", options: targets }).on("change", () => {
          // Re-seed "to (at full)" so the new parameter actually moves — a blanket 1 is invisible for
          // wide-range params like hueShift (±180°) — then reflect the new value in the field.
          slot.to = defaultToFor(slot.target);
          onChange();
          this.pane.refresh();
        });
        bf.addBinding(slot, "to", { label: "to (at full)", step: 0.01 }).on("change", onChange);
        const tune = bf.addFolder({ title: "fine-tune", expanded: false });
        tune.addBinding(slot, "fromBase", { label: "start at rest value" }).on("change", onChange);
        tune.addBinding(slot, "from", { label: "start value", step: 0.01 }).on("change", onChange);
        tune.addBinding(slot, "smoothing", { min: 0, max: 1, step: 0.01 }).on("change", onChange);
        bf.addButton({ title: "✕ Remove reaction" }).on("click", () => {
          slots.splice(i, 1);
          onChange();
          render();
        });
      });
      folder.addButton({ title: "＋ Add reaction" }).on("click", () => {
        // Seed a working reaction (hover is demonstrable without the scroll test) so it persists and
        // reacts immediately; the user retargets/retriggers from there.
        const slot = uiSlotFrom(undefined, defaultTarget);
        slot.source = "hover";
        slots.push(slot);
        onChange();
        render();
      });
    };
    render();
  }

  /** Every rebuild goes through here. A binding's own change handler can't dispose the pane it is
   *  running inside, so the rebuild is deferred to the next macrotask — which also puts it outside
   *  the originating caller's try/catch (a JSON "Apply", say). That's why the error boundary lives
   *  in buildSafely below rather than at the ~10 call sites. */
  /**
   * Reveal a wave's config: expand its folder, scroll it into view and flash it. `null` clears.
   *
   * Called when a wave is selected in the viewport — double-clicking a ribbon, or picking one with
   * the transform gizmo — so the panel follows the canvas instead of leaving the author to hunt for
   * "Wave 3" in a rail of identical folders.
   */
  focusWave(index: number | null): void {
    this.focusedWave = index;
    this.paintWaveFocus();
  }

  /**
   * Apply the current focus to the live folders.
   *
   * Split from {@link focusWave} because a rebuild destroys every folder: the panel re-applies the
   * focus afterwards rather than the caller having to know a rebuild was pending.
   */
  private paintWaveFocus(): void {
    for (const { self } of this.waveFolders.values()) {
      self.element.classList.remove("is-focused");
    }
    if (this.focusedWave === null) return;
    const entry = this.waveFolders.get(this.focusedWave);
    if (!entry) return; // rebuild in flight; rebuildPanel() paints again once the folders exist
    // Outside in: a wave's own toggle does nothing while the Waves folder above it is collapsed.
    entry.parent.expanded = true;
    entry.self.expanded = true;
    entry.self.element.classList.add("is-focused");
    // Restarting the flash needs the animation removed and reflowed, or re-selecting the same wave
    // is silent — the class is already there, so the browser has nothing to re-trigger.
    const title = entry.self.element.querySelector<HTMLElement>(":scope > .tp-fldv_t");
    if (title) {
      title.style.animation = "none";
      void title.offsetWidth;
      title.style.animation = "";
    }
    // Scroll the PANEL, explicitly. scrollIntoView picks its own scroll container by walking
    // ancestors, which here can land on the page instead of the rail — the folder got its highlight
    // but the pane never moved. Measuring against the container and driving its scrollTop is
    // unambiguous about which thing scrolls and where it stops.
    const box = entry.self.element.getBoundingClientRect();
    const frame = this.container.getBoundingClientRect();
    const delta = box.top - frame.top - Math.max(0, (frame.height - box.height) / 2);
    const smooth = !matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.container.scrollTo({
      top: Math.max(0, this.container.scrollTop + delta),
      behavior: smooth ? "smooth" : "auto",
    });
  }

  private scheduleRebuild(): void {
    setTimeout(() => this.rebuildPanel(), 0);
  }

  private rebuildPanel(): void {
    // Remember which folders are open so the rebuild doesn't reset them.
    for (const f of this.folders) this.foldState[f.title] = f.api.expanded;
    // Disposing + recreating the pane resets #panel's scroll to the top, which yanks the view
    // away from the section being edited (e.g. a wave's 🎲, a drag-in-3D toggle, or any add/remove that
    // rebuilds). Capture the scroll offset and restore it — synchronously, then again next frame so
    // async editor/thumbnail layout (per-wave GradientEditor/PaletteDropdown) can't clobber it.
    const scrollTop = this.container.scrollTop;
    this.teardownPanel();
    this.buildSafely();
    // A pending wave focus OWNS the scroll position: restoring the old offset and then scrolling to
    // the folder makes the two fight over the same frame, and the restore wins whenever the focus
    // scroll animates. Selecting a wave is a deliberate "show me this", so it takes precedence over
    // putting the rail back where it was.
    const focusing = this.focusedWave !== null && this.waveFolders.has(this.focusedWave);
    if (!focusing) this.container.scrollTop = scrollTop;
    requestAnimationFrame(() => {
      if (focusing) this.paintWaveFocus();
      else this.container.scrollTop = scrollTop;
    });
    if (focusing) this.paintWaveFocus();
  }

  /**
   * The panel's error boundary. `build()` walks the whole document to create several hundred
   * bindings, and Tweakpane throws for a value it has no controller for — anything that isn't a
   * number/string/boolean/colour. So a config that omits a bound field, or retypes one (a
   * hand-edited JSON dropping `timeOffset`, an older save-state, a share link from a future
   * version), took down the entire panel: rebuildPanel has already disposed the old pane by the
   * time build runs, so the throw left an empty rail AND a raw stack trace in the user's face.
   *
   * A build failure is nearly always a config the normalizers should have repaired, so: renormalize
   * and build once more. That fixes the field and the user keeps a working panel — the first
   * failure is logged rather than shown, so it stays visible to us without being the user's
   * problem. Only if the retry also fails is the config genuinely beyond repair, and then a
   * recovery card beats an empty rail. The canvas is never affected either way (it lives outside
   * this.container, and the renderer holds the same config object).
   */
  private buildSafely(): void {
    try {
      this.build();
      return;
    } catch (err) {
      console.error("[wave-studio] control panel build failed; repairing config and retrying", err);
    }
    // build() may have thrown midway, leaving a half-built pane (and editors) mounted — tear those
    // down before the retry, or the second build appends a second copy of the panel.
    this.teardownPanel();
    try {
      ensureStudioConfig(this.config);
      this.build();
    } catch (err) {
      console.error("[wave-studio] control panel unrecoverable", err);
      this.teardownPanel();
      this.showRecoveryCard(err);
    }
  }

  /**
   * Tear the current panel down: the colour editors, the Tweakpane instance, and anything else left
   * in the container — a recovery card from an earlier failure, or the DOM of a half-finished build.
   *
   * Best-effort on purpose. The pane may be half-constructed, not yet built, or already disposed
   * (Tweakpane's own `dispose()` throws "View has been already disposed" the second time), and a
   * throw in teardown must neither mask the build error we're recovering from nor escape to the
   * window handler — which is exactly what left the panel dead after a failed build.
   */
  private teardownPanel(): void {
    try {
      this.disposeEditor();
      this.pane?.dispose();
    } catch {
      /* half-built, already disposed, or never constructed */
    }
    this.folders = [];
    this.waveFolders.clear();
    this.container.replaceChildren();
  }

  /** Shown only when even a renormalized config can't build a panel. Keeps the studio usable —
   *  the wave is still rendering, and the config is still exportable — instead of pairing an empty
   *  rail with the global error overlay. */
  private showRecoveryCard(err: unknown): void {
    const card = document.createElement("div");
    card.className = "wv-panel-error";
    card.style.cssText =
      "margin:8px;padding:12px;border-radius:6px;border:1px solid rgba(255,90,90,0.45);" +
      "background:rgba(120,12,12,0.35);color:#f3d6d6;" +
      "font:12px/1.5 ui-sans-serif,system-ui,-apple-system,sans-serif;";
    const detail = err instanceof Error ? (err.stack ?? err.message) : String(err);
    const title = document.createElement("div");
    title.style.cssText = "font-weight:600;color:#fff;margin-bottom:6px;";
    title.textContent = "The controls couldn't be built";
    const body = document.createElement("div");
    body.textContent =
      "This config has a value the panel can't edit. The wave is still rendering and you can " +
      "still export or edit the JSON — resetting to the default gives you the controls back.";
    card.append(title, body);

    const row = document.createElement("div");
    row.style.cssText = "display:flex;gap:6px;flex-wrap:wrap;margin-top:10px;";
    const mkBtn = (label: string, onClick: () => void): void => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = label;
      b.style.cssText =
        "padding:5px 10px;border-radius:4px;cursor:pointer;color:#fff;" +
        "background:rgba(255,255,255,0.12);border:1px solid rgba(255,255,255,0.24);font:inherit;";
      b.addEventListener("click", onClick);
      row.appendChild(b);
    };
    mkBtn("Reset to default", () => this.hooks.onReset?.());
    mkBtn("Edit config (JSON)", () => this.hooks.onEditConfig?.());
    mkBtn("Try again", () => this.scheduleRebuild());
    mkBtn("Copy error", () => void navigator.clipboard?.writeText(detail).catch(() => {}));
    card.appendChild(row);
    this.container.appendChild(card);
  }

  private build(): void {
    const cfg = this.config;
    // The renderer already canonicalizes any config via ensureStudioConfig; run the scene + wave
    // normalizers here too (idempotent) so the panel is robust even if built before the renderer.
    ensureSceneDefaults(cfg);
    cfg.waves.forEach(normalizeWave);
    const pane = new Pane({ container: this.container, title: "Wave Studio" });
    this.pane = pane;

    // Wave Studio logo to the left of the collapsable's title. Tweakpane centres the root title,
    // so switch the title bar to a left-aligned flex row (the collapse marker stays absolute-right).
    const titleBar = this.container.querySelector<HTMLElement>(".tp-rotv_b");
    const titleText = titleBar?.querySelector<HTMLElement>(".tp-rotv_t");
    if (titleBar && titleText && !titleBar.querySelector(".wv-logo")) {
      titleBar.style.display = "flex";
      titleBar.style.alignItems = "center";
      titleBar.style.paddingLeft = "10px";
      titleText.style.flex = "1 1 auto";
      titleText.style.width = "auto";
      titleText.style.textAlign = "left";
      const logo = document.createElement("img");
      logo.className = "wv-logo";
      logo.src = waveStudioLogoUrl;
      logo.alt = "";
      logo.setAttribute("aria-hidden", "true");
      logo.style.cssText =
        "width:18px;height:18px;margin-right:8px;flex:0 0 auto;object-fit:contain;";
      titleBar.insertBefore(logo, titleText);
    }

    // Search box to filter the many knobs by label/section name. Created here but mounted at the
    // TOP of the pane content at the end of build() — so it sits under the "Wave Studio" title and
    // collapses with the pane. (Inserting it now would sink below the folders, since Tweakpane
    // appends each folder after any custom node already present.)
    const search = document.createElement("input");
    search.type = "search";
    search.placeholder = "search controls…";
    search.className = "wv-search";
    search.value = this.searchQuery;
    search.style.cssText =
      "width:100%;box-sizing:border-box;margin:2px 0 8px;padding:6px 9px;border-radius:5px;outline:none;" +
      "font:12px ui-sans-serif,system-ui,-apple-system,sans-serif;color:#d6d7db;" +
      "background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.14);";
    search.addEventListener("input", () => {
      this.searchQuery = search.value;
      this.applyFilter();
    });
    const paneContent = this.container.querySelector(".tp-rotv_c") ?? this.container;
    // Keep sliders in sync while a light is dragged via its 3D gizmo, or while the camera is
    // moved via orbit/zoom/pan (guarded by this.camSyncing; see the field's doc).
    const camP = this.camP;
    camP.zoom = cfg.cameraZoom ?? 1;
    const syncCam = (): void => {
      const o = this.renderer.getCameraOrbit();
      camP.azimuth = roundTo(o.azimuth, 1);
      camP.elevation = roundTo(o.elevation, 1);
      camP.distance = o.distance;
      camP.panX = roundTo(o.panX, 1);
      camP.panY = roundTo(o.panY, 1);
      camP.zoom = roundTo(this.renderer.getZoom(), 2);
    };
    syncCam();
    const syncPanel = (): void => {
      this.camSyncing = true;
      syncCam();
      pane.refresh();
      this.camSyncing = false;
    };
    // Camera drags fire per pointermove, so they refresh only the Camera folder's bindings —
    // a full pane.refresh() walks every binding in the panel (hundreds at high wave counts).
    let camFolder: FolderApi | undefined;
    const syncCameraPanel = (): void => {
      this.camSyncing = true;
      syncCam();
      camFolder?.refresh();
      this.camSyncing = false;
    };
    // Light & wave gizmo drags are undoable edits, so they mark the history dirty; camera
    // orbit/zoom/pan is deliberately NOT undoable (view state), so onCameraChanged stays a plain
    // panel sync. (onEdit is coalesced, so firing continuously during a drag is fine.)
    this.renderer.onLightsChanged = () => {
      syncPanel();
      this.hooks.onEdit?.();
    };
    this.renderer.onCameraChanged = syncCameraPanel;
    // A wave gizmo drag mutates the dragged wave's position/rotation — refresh the panel so
    // that wave's Transform sliders track the drag live.
    this.renderer.onWaveChanged = (selected: number) => {
      syncPanel();
      this.focusWave(selected);
      this.hooks.onEdit?.();
    };
    // Path editing is all direct manipulation, so the gestures have to be on screen while it is on —
    // and the panel has to rebuild, since its Path buttons read "Add"/"Clear" off the wave's state.
    // Whole-wave transform editing has the same problem as path editing: the gestures are on the
    // canvas, not in the panel, so they have to be on screen while the mode is on.
    this.renderer.onWaveEditChanged = (waveIndex: number) => {
      showWaveHints(
        waveIndex,
        () => void this.renderer.leaveEditing(),
        this.config.waves[waveIndex]?.name,
        this.renderer.getGizmoMode(),
      );
      this.focusWave(waveIndex < 0 ? null : waveIndex);
      this.scheduleRebuild();
    };
    this.renderer.onPathEditChanged = (waveIndex: number) => {
      // The bar's Done button leaves the mode, which is the only exit that is visible on screen.
      showPathHints(
        waveIndex,
        () => void this.renderer.setPathEditMode(-1),
        this.config.waves[waveIndex]?.name,
      );
      // Set the focus BEFORE the rebuild: the folders are about to be replaced, and rebuildPanel
      // re-paints the focus once the new ones exist.
      this.focusWave(waveIndex < 0 ? null : waveIndex);
      this.scheduleRebuild();
    };

    const refresh = (): void => {
      this.clearPresetIndicator(); // a manual edit means the config no longer matches a preset
      this.renderer.refresh();
      this.hooks.onEdit?.(); // record for undo/redo (coalesced into one entry per gesture)
    };

    // Top-level folder that remembers its expanded state across rebuilds.
    type Folder = FolderApi;
    this.folders = [];
    const mkFolder = (title: string, expanded: boolean): Folder => {
      const api = pane.addFolder({ title, expanded: this.foldState[title] ?? expanded });
      // Tag top-level sections so CSS can space them apart (see #panel .wv-section in style.css).
      api.element.classList.add("wv-section");
      this.folders.push({ title, api });
      return api;
    };
    // Thin rule under a control row (added via sepAfter) to group logically-related knobs in a folder.
    injectStyleOnce(
      "wv-sep-style",
      ".wv-sep{padding-bottom:6px;margin-bottom:6px;" +
        "border-bottom:1px solid color-mix(in srgb, currentColor 14%, transparent)}",
    );

    // Tweakpane's combined point widgets (x/y/z in one row) are fiddly, so split
    // every Vec2/Vec3 into individual labelled 1-D sliders — one slider per axis.
    const vec = (
      folder: Folder,
      obj: object,
      label: string,
      opts: { min?: number; max?: number; step?: number },
      axisLabels: [string, string, string] = ["X", "Y", "Z"],
    ): void => {
      const rec = obj as Record<string, number>;
      (["x", "y", "z"] as const).forEach((k, i) => {
        if (!(k in rec)) return;
        folder
          .addBinding(rec, k, { label: `${label} ${axisLabels[i]}`, ...opts })
          .on("change", refresh);
      });
    };

    // A per-section "randomize" button: mutate only this section, then push to the
    // renderer + refresh the sliders. `after` handles non-binding widgets (gradient
    // editor) or camera reframing.
    const randomBtn = (folder: Folder, fn: (c: StudioConfig) => void, after?: () => void): void => {
      const btn = folder.addButton({ title: "🎲 randomize" });
      btn.on("click", () => {
        fn(cfg);
        refresh();
        pane.refresh();
        after?.();
      });
      seatRandomAtTop(folder, btn.element);
    };

    this.buildOutputFolder(pane, mkFolder);
    this.buildActionsFolder(mkFolder);
    this.buildGlobalFolder(mkFolder, randomBtn, cfg, refresh);
    this.buildPostFxFolder(mkFolder, randomBtn, cfg, refresh);
    this.buildBackgroundFolder(pane, mkFolder, randomBtn, cfg, refresh);
    camFolder = this.buildCameraFolder(mkFolder, cfg);
    this.buildLightsFolder(mkFolder, randomBtn, vec, cfg, refresh);
    this.buildSceneInteractionFolder(mkFolder, cfg, refresh);
    // Particles are per-wave now (built inside buildWaveFolder), not a scene folder.

    // ---- Waves ----
    // Each WaveConfig is a COMPLETE wave: its own colour/gradient, finish, displacement, twist,
    // transform and blend — no duplicated "global" controls. Adding a wave clones the last.
    // (The whole document is StudioConfig = scene + waves: WaveConfig[].)
    const buildWaveFolder = (parent: Folder, wave: WaveConfig, index: number): void => {
      const fallbackTitle = `Wave ${index + 1}`;
      const sf = parent.addFolder({ title: wave.name ?? fallbackTitle, expanded: true });
      this.waveFolders.set(index, { self: sf, parent });
      // Rename. Bound through a proxy because `name` is optional and Tweakpane cannot bind
      // undefined; clearing the field puts it back to undefined so the wave falls back to its
      // number rather than carrying an empty string. A stack of "Wave 1..5" tells you nothing
      // about which is the collar and which is the sheet.
      const nameProxy = { name: wave.name ?? "" };
      const nameRow = sf.addBinding(nameProxy, "name", { label: "name" });
      // Tweakpane ignores a `placeholder` option here, so set it on the input: an empty field would
      // otherwise give no clue that the wave still has a name ("Wave 1") to fall back to.
      nameRow.element.querySelector("input")?.setAttribute("placeholder", fallbackTitle);
      nameRow.on("change", () => {
        const next = nameProxy.name.trim();
        wave.name = next || undefined;
        sf.title = wave.name ?? fallbackTitle;
        // Keep the hint bar honest while it is up — it names the wave being shaped.
        if (this.renderer.pathEditWave() === index) {
          showPathHints(index, () => void this.renderer.setPathEditMode(-1), wave.name);
        }
        this.clearPresetIndicator();
        this.hooks.onEdit?.();
      });
      // Per-section 🎲 that mutates only this wave's section, then rebuilds so the sliders
      // (some of which bind to replaced Vec objects) reflect the new values.
      const sectionRandom = (folder: Folder, fn: (s: WaveConfig) => void): void => {
        const btn = folder.addButton({ title: "🎲 randomize" });
        btn.on("click", () => {
          fn(wave);
          refresh();
          this.scheduleRebuild();
        });
        seatRandomAtTop(folder, btn.element);
      };
      sf.addButton({ title: "🎲 randomize wave" }).on("click", () => {
        randomizeWave(wave);
        refresh();
        this.scheduleRebuild();
      });
      if (cfg.waves.length > 1) {
        sf.addButton({ title: "✕ remove wave" }).on("click", () => {
          cfg.waves.splice(index, 1);
          cfg.waveCount = cfg.waves.length;
          this.rebuildWaves();
        });
      }

      // Compositing (how this wave stacks on the others).
      sf.addBinding(wave, "opacity", { min: 0, max: 1, step: 0.01 }).on("change", refresh);
      // Kept as a handle: glass draws opaque and never reads it, so the material switch greys it out.
      const bBlend = sf
        .addBinding(wave, "blendMode", {
          label: "blend",
          options: {
            Squared: "squared",
            Normal: "normal",
            Additive: "additive",
            Multiply: "multiply",
          },
        })
        .on("change", refresh);
      sepAfter(bBlend);
      sf.addBinding(wave, "speed", { min: 0, max: 1, step: 0.01 }).on("change", refresh);
      sf.addBinding(wave, "seed", { min: 0, max: 20, step: 0.1 }).on("change", refresh);

      // How this wave reacts to the pointer + inputs (hover / click / reactions). Built here but
      // positioned last among the wave's sub-sections (see the reorder below).
      const waveIx = this.buildWaveInteraction(sf, wave, refresh);

      // --- Color & Gradient ---
      const gradF = sf.addFolder({ title: "Color & Gradient", expanded: true });
      const gradContent =
        (gradF.element.querySelector(".tp-fldv_c") as HTMLElement | null) ?? gradF.element;
      // Under glass the palette IS still read — it sets the hue of what the sheet lets through — but
      // tint and density in Finish decide how much of it shows, so say so here rather than leave a
      // full gradient editor that seems to do nothing at the default tint. Seated by the material
      // switch below, once the folder's rows exist.
      const glassNote = document.createElement("div");
      glassNote.className = "wv-ctl-cap wv-glass-note";
      glassNote.textContent =
        "glass: the palette only sets the hue of what the sheet lets through — tint & density (Finish) decide how much";
      glassNote.hidden = true;
      let swatchRaf = 0;
      const gradientEditor = new GradientEditor(gradContent, () => wave.palette, {
        onChange: () => {
          refresh();
          // Coalesce the trigger-swatch rebuild (a 256×64 CPU palette render) to one per
          // frame — stop drags fire onChange per pointermove.
          if (!swatchRaf) {
            swatchRaf = requestAnimationFrame(() => {
              swatchRaf = 0;
              paletteDropdown.refresh();
            });
          }
        },
        max: MAX_COLORS,
      });
      this.waveGradientEditors.push(gradientEditor);
      const meshEditor = new MeshGradientEditor(
        gradContent,
        () => wave.meshGradientPoints,
        () => wave.meshGradientSoftness,
        { onChange: refresh, max: MAX_MESH_POINTS },
      );
      this.waveMeshEditors.push(meshEditor);
      gradF
        .addBinding(wave, "gradientType", {
          label: "type",
          options: { Linear: "linear", Radial: "radial", Conic: "conic", Mesh: "mesh" },
        })
        .on("change", () => {
          updatePaletteControls();
          refresh();
        });
      const bGradAngle = gradF
        .addBinding(wave, "gradientAngle", { label: "angle°", min: 0, max: 360, step: 1 })
        .on("change", refresh);
      const bGradShift = gradF
        .addBinding(wave, "gradientShift", { label: "2D warp", min: 0, max: 0.6, step: 0.01 })
        .on("change", refresh);
      const bMeshSoftness = gradF
        .addBinding(wave, "meshGradientSoftness", {
          label: "mesh softness",
          min: 0,
          max: 1,
          step: 0.01,
        })
        .on("change", () => {
          meshEditor.refresh();
          refresh();
        });
      sepAfter(bMeshSoftness);
      const bUseTex = gradF
        .addBinding(wave, "usePaletteTexture", { label: "palette 2D" })
        .on("change", () => {
          updatePaletteControls();
          refresh();
        });
      const thumbFor = (id: string): HTMLCanvasElement =>
        id === "hero"
          ? buildHeroPaletteCanvas()
          : id === "stops"
            ? buildPaletteCanvas({
                stops: wave.palette,
                edgeColor: wave.paletteEdgeColor,
                edgeAmount: wave.paletteEdgeAmount,
              })
            : paletteMapCanvas(PALETTE_MAPS[id]);
      const ddOptions: PaletteOption[] = [{ id: "hero", label: "Hero", group: "Image maps" }];
      for (const [id, def] of Object.entries(PALETTE_MAPS))
        if (def.kind === "image") ddOptions.push({ id, label: def.label, group: "Image maps" });
      for (const [id, def] of Object.entries(PALETTE_MAPS))
        if (def.kind === "gradient")
          ddOptions.push({ id, label: def.label, group: "Gradient presets" });
      ddOptions.push({ id: "stops", label: "Custom stops", group: "Editable" });
      const paletteDropdown = new PaletteDropdown(gradContent, {
        options: ddOptions,
        thumbFor,
        selectedId: () =>
          wave.paletteVideoUrl || wave.paletteImageUrl ? null : wave.paletteSource,
        customLabel: () =>
          wave.paletteVideoUrl ? "Custom video" : wave.paletteImageUrl ? "Custom image" : null,
        onSelect: (id) => {
          wave.paletteImageUrl = undefined;
          wave.paletteVideoUrl = undefined;
          const def = PALETTE_MAPS[id];
          if (def?.kind === "gradient" && def.stops?.length) {
            wave.palette = def.stops
              .slice(0, MAX_COLORS)
              .map((stop) => ({ color: stop.color, pos: stop.pos }));
            if (typeof def.edgeColor === "string") wave.paletteEdgeColor = def.edgeColor;
            if (typeof def.edgeAmount === "number") wave.paletteEdgeAmount = def.edgeAmount;
            wave.usePaletteTexture = true;
            wave.paletteSource = "stops";
          } else {
            wave.paletteSource = id;
          }
          updatePaletteControls();
          gradientEditor.refresh();
          this.pane.refresh();
          refresh();
        },
      });
      this.wavePaletteDropdowns.push(paletteDropdown);
      // Caption it. Unlabelled, this picker just sat at the top of the folder with no indication
      // that it was the palette PRESET list rather than some property of the controls under it.
      // Same wording as the Particles folder's dust picker, since they do the same job.
      const paletteCap = document.createElement("div");
      paletteCap.className = "wv-ctl-cap wv-picker-cap";
      paletteCap.textContent = "PRESET STYLE";
      gradContent.insertBefore(paletteDropdown.element, gradContent.firstChild);
      gradContent.insertBefore(paletteCap, paletteDropdown.element);
      const loadPaletteBtn = gradF
        .addButton({ title: "📂 load palette image / video…" })
        .on("click", () => {
          pickMediaDataUrl((url, kind) => {
            wave.paletteImageUrl = kind === "image" ? url : undefined;
            wave.paletteVideoUrl = kind === "video" ? url : undefined;
            wave.paletteTextureScale = { x: 1, y: 1 };
            wave.paletteTextureOffset = { x: 0, y: 0 };
            wave.paletteTextureRotation = 0;
            wave.usePaletteTexture = true;
            updatePaletteControls();
            refresh();
          });
        });
      const bPaletteScaleX = gradF
        .addBinding(wave.paletteTextureScale, "x", {
          label: "media scale X",
          min: 0.1,
          max: 8,
          step: 0.05,
        })
        .on("change", refresh);
      const bPaletteScaleY = gradF
        .addBinding(wave.paletteTextureScale, "y", {
          label: "media scale Y",
          min: 0.1,
          max: 8,
          step: 0.05,
        })
        .on("change", refresh);
      const bPaletteOffsetX = gradF
        .addBinding(wave.paletteTextureOffset, "x", {
          label: "media offset X",
          min: -4,
          max: 4,
          step: 0.01,
        })
        .on("change", refresh);
      const bPaletteOffsetY = gradF
        .addBinding(wave.paletteTextureOffset, "y", {
          label: "media offset Y",
          min: -4,
          max: 4,
          step: 0.01,
        })
        .on("change", refresh);
      const bPaletteRotation = gradF
        .addBinding(wave, "paletteTextureRotation", {
          label: "media rotation°",
          min: -180,
          max: 180,
          step: 1,
        })
        .on("change", refresh);
      // Palette drift — animate the colour along the ribbon (offset/sec), independent of the
      // geometry motion. Applies to any texture palette (hero LUT, maps, custom media).
      const bPaletteDriftX = gradF
        .addBinding(wave, "paletteDriftX", { label: "color drift X", min: -1, max: 1, step: 0.01 })
        .on("change", refresh);
      const bPaletteDriftY = gradF
        .addBinding(wave, "paletteDriftY", { label: "color drift Y", min: -1, max: 1, step: 0.01 })
        .on("change", refresh);
      sepAfter(bPaletteDriftY);
      const bEdgeColor = gradF
        .addBinding(wave, "paletteEdgeColor", { view: "color", label: "edge tint" })
        .on("change", () => {
          refresh();
          paletteDropdown.refresh();
        });
      const bEdgeAmt = gradF
        .addBinding(wave, "paletteEdgeAmount", { label: "edge amt", min: 0, max: 1, step: 0.01 })
        .on("change", () => {
          refresh();
          paletteDropdown.refresh();
        });
      sepAfter(bEdgeAmt);
      gradF.addBinding(wave, "hueShift", { min: -180, max: 180, step: 1 }).on("change", refresh);
      gradF.addBinding(wave, "colorContrast", { min: 0, max: 2, step: 0.01 }).on("change", refresh);
      gradF
        .addBinding(wave, "colorSaturation", { min: 0, max: 2, step: 0.01 })
        .on("change", refresh);
      sectionRandom(gradF, (s) => {
        randomizeGradient(s);
        randomizeColor(s);
      });
      const updatePaletteControls = (): void => {
        const tex = wave.usePaletteTexture;
        const custom = !!(wave.paletteVideoUrl || wave.paletteImageUrl);
        const isStops = wave.paletteSource === "stops";
        const isMesh = wave.gradientType === "mesh";
        const stopsActive = !isMesh && !custom && (!tex || isStops);
        const procActive = !isMesh && !tex;
        const edgeActive = !isMesh && tex && !custom && isStops;
        gradientEditor.setEnabled(stopsActive);
        gradientEditor.setVisible(!isMesh);
        meshEditor.setVisible(isMesh);
        bGradAngle.disabled = !procActive;
        bGradShift.disabled = !procActive;
        bMeshSoftness.hidden = !isMesh;
        bUseTex.disabled = isMesh;
        paletteDropdown.element.hidden = isMesh;
        loadPaletteBtn.hidden = isMesh;
        bPaletteScaleX.hidden = isMesh || !custom;
        bPaletteScaleY.hidden = isMesh || !custom;
        bPaletteOffsetX.hidden = isMesh || !custom;
        bPaletteOffsetY.hidden = isMesh || !custom;
        bPaletteRotation.hidden = isMesh || !custom;
        // Drift applies to any texture palette (not mesh / procedural stops), not just custom media.
        bPaletteDriftX.hidden = isMesh || !tex;
        bPaletteDriftY.hidden = isMesh || !tex;
        bEdgeColor.disabled = !edgeActive;
        bEdgeAmt.disabled = !edgeActive;
        paletteDropdown.refresh();
      };
      updatePaletteControls();

      // --- Finish (surface material) ---
      // Built after Color & Gradient but SEATED above it (see the order at the end): the material
      // decides what the palette even means, so it is chosen first.
      let bandsFolder: FolderApi | undefined; // Noise Bands, built later; only the solid theme reads them
      const finF = sf.addFolder({ title: "Finish", expanded: true });
      finF
        .addBinding(wave, "theme", {
          label: "material",
          options: { solid: "solid", wireframe: "wireframe", glass: "glass" },
        })
        .on("change", () => {
          updateMaterialControls();
          refresh();
        });
      const bFiberCount = finF
        .addBinding(wave, "fiberCount", { min: 1, max: 1200, step: 1, label: "streak freq" })
        .on("change", refresh);
      const bFiberStrength = finF
        .addBinding(wave, "fiberStrength", { min: 0, max: 1, step: 0.01, label: "streak strength" })
        .on("change", refresh);
      sepAfter(bFiberStrength);
      const bTexture = finF
        .addBinding(wave, "texture", { min: 0, max: 1, step: 0.01 })
        .on("change", refresh);
      const bRoundness = finF
        .addBinding(wave, "roundness", { min: 0, max: 1.2, step: 0.01, label: "roundness" })
        .on("change", refresh);
      const bSheen = finF
        .addBinding(wave, "sheen", { min: 0, max: 2, step: 0.01, label: "sheen" })
        .on("change", refresh);
      const bIridescence = finF
        .addBinding(wave, "iridescence", { min: 0, max: 1, step: 0.01, label: "iridescence" })
        .on("change", refresh);
      sepAfter(bIridescence);
      const bCreaseLight = finF
        .addBinding(wave, "creaseLight", { min: 0, max: 6, step: 0.01, label: "crease light" })
        .on("change", refresh);
      const bCreaseSharpness = finF
        .addBinding(wave, "creaseSharpness", {
          min: 0.1,
          max: 4,
          step: 0.01,
          label: "crease sharpness",
        })
        .on("change", refresh);
      const bCreaseSoftness = finF
        .addBinding(wave, "creaseSoftness", {
          min: 0.05,
          max: 2,
          step: 0.01,
          label: "crease softness",
        })
        .on("change", refresh);
      sepAfter(bCreaseSoftness);
      const bEdgeFade = finF
        .addBinding(wave, "edgeFade", { min: 0, max: 0.5, step: 0.01 })
        .on("change", refresh);
      // Ribbon long-edge softness (0.1 = original). Recompiles on leaving/returning to 0.1.
      const bEdgeFeather = finF
        .addBinding(wave, "edgeFeather", { min: 0, max: 0.5, step: 0.01, label: "edge feather" })
        .on("change", refresh);
      sepAfter(bEdgeFeather);
      // Depth tint — fade far fragments toward a colour for atmospheric depth (esp. wave stacks).
      const bDepthTint = finF
        .addBinding(wave, "depthTint", { min: 0, max: 1, step: 0.01, label: "depth tint" })
        .on("change", refresh);
      const bDepthTintColor = finF
        .addBinding(wave, "depthTintColor", { view: "color", label: "depth tint color" })
        .on("change", refresh);
      sepAfter(bDepthTintColor);
      const bLineAmount = finF
        .addBinding(wave, "lineAmount", { min: 1, max: 1200, step: 1, label: "line count" })
        .on("change", refresh);
      const bLineThickness = finF
        .addBinding(wave, "lineThickness", { min: 0, max: 3, step: 0.01, label: "line thickness" })
        .on("change", refresh);
      const bLineFalloff = finF
        .addBinding(wave, "lineDerivativePower", {
          min: 0,
          max: 2,
          step: 0.01,
          label: "line falloff",
        })
        .on("change", refresh);
      // Stripe hardening: at 0 the strand is a soft ramp (thickness fades the gaps away with the
      // strands), so raising this turns "line thickness" into a duty cycle and gives dense ink with
      // crisp gaps — the engraved look. See lineSharpness in config/model.
      const bLineSharpness = finF
        .addBinding(wave, "lineSharpness", {
          min: 0,
          max: 1,
          step: 0.01,
          label: "line sharpness",
        })
        .on("change", refresh);
      const bLineDepthFade = finF
        .addBinding(wave, "lineDepthFade", { min: 0, max: 1, step: 0.01, label: "depth fade" })
        .on("change", refresh);
      // What sits between the strands, as ONE field: the page background by default, a colour to
      // make the ribbon its own opaque body, "transparent" to let stacked folds show through.
      const gapProxy = { gap: wave.lineGapColor ?? this.config.background };
      const bLineGap = finF
        .addBinding(gapProxy, "gap", { view: "color", label: "gap colour" })
        .on("change", () => {
          wave.lineGapColor = gapProxy.gap;
          refresh();
        });
      // Lit / round strands: a stripe is otherwise a mask with no cross-section, so no highlight can
      // run along it and a dense wireframe reads as hatching however it is lit.
      const bLineLight = finF
        .addBinding(wave, "lineLight", { min: 0, max: 1, step: 0.01, label: "strand light" })
        .on("change", refresh);
      const bRungAmount = finF
        .addBinding(wave, "rungAmount", { min: 0, max: 400, step: 1, label: "rung count" })
        .on("change", refresh);
      const bRungThickness = finF
        .addBinding(wave, "rungThickness", { min: 0, max: 6, step: 0.05, label: "rung thickness" })
        .on("change", refresh);
      // --- Glass ---
      // Present-only on the config, so the panel edits a PROXY seeded from the wave's current
      // values (or the theme's defaults) and writes back on change. That keeps a solid or
      // wireframe wave's JSON free of a dozen glass fields it will never read.
      const glassProxy = {
        glassPath: wave.glassPath ?? 0.45,
        glassDensity: wave.glassDensity ?? 1.2,
        glassTint: wave.glassTint ?? 0.12,
        glassStrength: wave.glassStrength ?? 90,
        glassChroma: wave.glassChroma ?? 0.7,
        glassFrost: wave.glassFrost ?? 0.08,
        glassRim: wave.glassRim ?? 0.5,
        glassSpec: wave.glassSpec ?? 1.2,
        glassIrid: wave.glassIrid ?? 0,
        glassFilmNm: wave.glassFilmNm ?? 380,
        glassIor: wave.glassIor ?? 1.45,
        glassVibrancy: wave.glassVibrancy ?? 0.05,
        glassRimPower: wave.glassRimPower ?? 1.2,
        glassRipple: wave.glassRipple ?? 0,
        glassRippleScale: wave.glassRippleScale ?? 0.012,
        glassFlow: wave.glassFlow ?? 0.9,
        glassCaustic: wave.glassCaustic ?? 0.4,
        glassLayerGain: wave.glassLayerGain ?? 0.6,
        glassFusion: wave.glassFusion ?? 0,
      };
      const b_glassPath = finF
        .addBinding(glassProxy, "glassPath", { min: 0, max: 3, step: 0.01, label: "thickness" })
        .on("change", () => {
          wave.glassPath = glassProxy.glassPath;
          refresh();
        });
      const b_glassDensity = finF
        .addBinding(glassProxy, "glassDensity", { min: 0, max: 12, step: 0.05, label: "density" })
        .on("change", () => {
          wave.glassDensity = glassProxy.glassDensity;
          refresh();
        });
      const b_glassTint = finF
        .addBinding(glassProxy, "glassTint", { min: 0, max: 1, step: 0.01, label: "tint" })
        .on("change", () => {
          wave.glassTint = glassProxy.glassTint;
          refresh();
        });
      const b_glassStrength = finF
        .addBinding(glassProxy, "glassStrength", {
          min: 0,
          max: 150,
          step: 1,
          label: "refraction px",
        })
        .on("change", () => {
          wave.glassStrength = glassProxy.glassStrength;
          refresh();
        });
      const b_glassChroma = finF
        .addBinding(glassProxy, "glassChroma", { min: 0, max: 2, step: 0.01, label: "dispersion" })
        .on("change", () => {
          wave.glassChroma = glassProxy.glassChroma;
          refresh();
        });
      const b_glassFrost = finF
        .addBinding(glassProxy, "glassFrost", { min: 0, max: 1, step: 0.01, label: "frost" })
        .on("change", () => {
          wave.glassFrost = glassProxy.glassFrost;
          refresh();
        });
      const b_glassRim = finF
        .addBinding(glassProxy, "glassRim", { min: 0, max: 2, step: 0.01, label: "rim" })
        .on("change", () => {
          wave.glassRim = glassProxy.glassRim;
          refresh();
        });
      const b_glassSpec = finF
        .addBinding(glassProxy, "glassSpec", { min: 0, max: 3, step: 0.01, label: "specular" })
        .on("change", () => {
          wave.glassSpec = glassProxy.glassSpec;
          refresh();
        });
      const b_glassIrid = finF
        .addBinding(glassProxy, "glassIrid", { min: 0, max: 1, step: 0.01, label: "iridescence" })
        .on("change", () => {
          wave.glassIrid = glassProxy.glassIrid;
          refresh();
        });
      const b_glassFilmNm = finF
        .addBinding(glassProxy, "glassFilmNm", { min: 50, max: 1500, step: 5, label: "film nm" })
        .on("change", () => {
          wave.glassFilmNm = glassProxy.glassFilmNm;
          refresh();
        });
      const b_glassIor = finF
        .addBinding(glassProxy, "glassIor", { min: 1.01, max: 3, step: 0.01, label: "ior" })
        .on("change", () => {
          wave.glassIor = glassProxy.glassIor;
          refresh();
        });
      const b_glassVibrancy = finF
        .addBinding(glassProxy, "glassVibrancy", { min: 0, max: 1, step: 0.01, label: "vibrancy" })
        .on("change", () => {
          wave.glassVibrancy = glassProxy.glassVibrancy;
          refresh();
        });
      const b_glassRimPower = finF
        .addBinding(glassProxy, "glassRimPower", {
          min: 0.1,
          max: 6,
          step: 0.05,
          label: "rim falloff",
        })
        .on("change", () => {
          wave.glassRimPower = glassProxy.glassRimPower;
          refresh();
        });
      const b_glassRipple = finF
        .addBinding(glassProxy, "glassRipple", { min: 0, max: 2, step: 0.01, label: "ripple" })
        .on("change", () => {
          wave.glassRipple = glassProxy.glassRipple;
          refresh();
        });
      const b_glassRippleScale = finF
        .addBinding(glassProxy, "glassRippleScale", {
          min: 0.001,
          max: 0.1,
          step: 0.001,
          label: "ripple scale",
        })
        .on("change", () => {
          wave.glassRippleScale = glassProxy.glassRippleScale;
          refresh();
        });
      const b_glassFlow = finF
        .addBinding(glassProxy, "glassFlow", { min: 0, max: 6, step: 0.05, label: "flow" })
        .on("change", () => {
          wave.glassFlow = glassProxy.glassFlow;
          refresh();
        });
      const b_glassCaustic = finF
        .addBinding(glassProxy, "glassCaustic", { min: 0, max: 1, step: 0.01, label: "caustics" })
        .on("change", () => {
          wave.glassCaustic = glassProxy.glassCaustic;
          refresh();
        });
      const b_glassLayerGain = finF
        .addBinding(glassProxy, "glassLayerGain", {
          min: 0,
          max: 3,
          step: 0.05,
          label: "fold thickness",
        })
        .on("change", () => {
          wave.glassLayerGain = glassProxy.glassLayerGain;
          refresh();
        });
      const b_glassFusion = finF
        .addBinding(glassProxy, "glassFusion", {
          min: 0,
          max: 1,
          step: 0.01,
          label: "droplet fusion",
        })
        .on("change", () => {
          wave.glassFusion = glassProxy.glassFusion;
          refresh();
        });
      const glassOnly = [
        b_glassPath,
        b_glassDensity,
        b_glassTint,
        b_glassStrength,
        b_glassChroma,
        b_glassFrost,
        b_glassRim,
        b_glassSpec,
        b_glassIrid,
        b_glassFilmNm,
        b_glassIor,
        b_glassVibrancy,
        b_glassRimPower,
        b_glassRipple,
        b_glassRippleScale,
        b_glassFlow,
        b_glassCaustic,
        b_glassLayerGain,
        b_glassFusion,
      ];
      const solidOnly = [
        bFiberCount,
        bFiberStrength,
        bTexture,
        bRoundness,
        bSheen,
        bIridescence,
        bCreaseLight,
        bCreaseSharpness,
        bCreaseSoftness,
        bEdgeFade,
        bEdgeFeather,
        bDepthTint,
        bDepthTintColor,
      ];
      const wireOnly = [
        bLineAmount,
        bLineThickness,
        bLineFalloff,
        bLineSharpness,
        bLineDepthFade,
        bLineGap,
        bLineLight,
        bRungAmount,
        bRungThickness,
      ];
      const updateMaterialControls = (): void => {
        const wire = wave.theme === "wireframe";
        const glass = wave.theme === "glass";
        for (const b of solidOnly) b.hidden = wire || glass;
        for (const b of wireOnly) b.hidden = !wire;
        for (const b of glassOnly) b.hidden = !glass;
        // What the other themes never read: glass draws opaque (no blend), and only the solid
        // fragment consumes the noise bands (they steer its streaks). Greyed / hidden rather than
        // silently inert.
        bBlend.disabled = glass;
        glassNote.hidden = !glass;
        if (bandsFolder) bandsFolder.hidden = wire || glass;
      };
      updateMaterialControls();
      sectionRandom(finF, randomizeFinish);
      // Second child of Color & Gradient: after its 🎲, before the palette picker.
      gradContent.insertBefore(glassNote, gradContent.children[1] ?? null);

      // --- Noise Bands ---
      const bandsF = sf.addFolder({ title: "Noise Bands", expanded: true });
      bandsFolder = bandsF;
      updateMaterialControls(); // now that the folder exists, hide it for the themes that never read it
      wave.noiseBands.forEach((band, bi) => {
        const sub = bandsF.addFolder({ title: `Band ${bi + 1}`, expanded: true });
        sub.addBinding(band, "startX", { min: 0, max: 1, step: 0.01 }).on("change", refresh);
        sub.addBinding(band, "endX", { min: 0, max: 1, step: 0.01 }).on("change", refresh);
        sub.addBinding(band, "startY", { min: 0, max: 1, step: 0.01 }).on("change", refresh);
        sub.addBinding(band, "endY", { min: 0, max: 1, step: 0.01 }).on("change", refresh);
        sub.addBinding(band, "feather", { min: 0, max: 1, step: 0.01 }).on("change", refresh);
        sub.addBinding(band, "strength", { min: 0, max: 2, step: 0.01 }).on("change", refresh);
        sub.addBinding(band, "frequency", { min: 1, max: 1200, step: 1 }).on("change", refresh);
        sub
          .addBinding(band, "colorAttenuation", { min: 0, max: 1, step: 0.01, label: "colorAtten" })
          .on("change", refresh);
        sub
          .addBinding(band, "parabolaPower", { min: 0, max: 5, step: 0.01, label: "parabola" })
          .on("change", refresh);
        sub.addButton({ title: "remove this band" }).on("click", () => {
          wave.noiseBands.splice(bi, 1);
          refresh();
          this.scheduleRebuild();
        });
      });
      if (wave.noiseBands.length < MAX_NOISE_BANDS) {
        bandsF.addButton({ title: "+ add band" }).on("click", () => {
          wave.noiseBands.push(createNoiseBand());
          refresh();
          this.scheduleRebuild();
        });
      }

      // --- Displacement ---
      const dispF = sf.addFolder({ title: "Displacement", expanded: true });
      vec(dispF, wave.displaceFrequency, "displace freq", { min: 0, max: 0.03, step: 0.0002 }, [
        "X (len)",
        "Z (wid)",
        "",
      ]);
      // ±120 rather than ±12: the old cap held the noise swell to 3% of the 400-unit ribbon, which
      // put every big-amplitude look (the weaving strands the helix pairs with) out of reach of the
      // panel entirely — configs were never clamped, so those were editable only as raw JSON.
      dispF
        .addBinding(wave, "displaceAmount", { min: -120, max: 120, step: 0.05 })
        .on("change", refresh);
      // Second octave: finer ripples riding on the broad swell (amount 0 = off).
      dispF
        .addBinding(wave, "detailAmount", { min: -6, max: 6, step: 0.05, label: "detail amount" })
        .on("change", refresh);
      dispF
        .addBinding(wave, "detailFrequency", {
          min: 0,
          max: 0.1,
          step: 0.001,
          label: "detail freq",
        })
        .on("change", refresh);
      sectionRandom(dispF, randomizeSpine);

      // --- Transform ---
      const trF = sf.addFolder({ title: "Transform", expanded: true });
      vec(trF, wave.position, "position", { min: -600, max: 600, step: 1 });
      vec(trF, wave.rotation, "rotation", { min: -180, max: 180, step: 0.1 });
      vec(trF, wave.scale, "scale", { min: 0, max: 30, step: 0.1 });
      sectionRandom(trF, randomizeTransform);

      // --- Twist ---
      const twF = sf.addFolder({ title: "Twist", expanded: true });
      vec(twF, wave.twistFrequency, "twist freq", { min: -2, max: 2, step: 0.002 });
      vec(twF, wave.twistPower, "twist power", { min: 0, max: 8, step: 0.05 });
      twF.addBinding(wave, "twistMotion", { label: "twist wobble" }).on("change", refresh);
      sectionRandom(twF, randomizeTwist);

      // --- Helix --- the periodic sweep the three twists can't express (their angle is a monotone
      // falloff). Open like its sibling shape sections, so the coil is discoverable rather than
      // hidden behind a twirl — it reads as inert until radius or roll is dialled up.
      const hxF = sf.addFolder({ title: "Helix", expanded: true });
      hxF
        .addBinding(wave, "helixTurns", { min: 0, max: 12, step: 0.05, label: "turns" })
        .on("change", refresh);
      hxF
        .addBinding(wave, "helixRadius", { min: -300, max: 300, step: 1, label: "radius" })
        .on("change", refresh);
      hxF
        .addBinding(wave, "helixRoll", { min: -1, max: 2, step: 0.01, label: "roll" })
        .on("change", refresh);
      hxF
        .addBinding(wave, "helixPhase", { min: -180, max: 180, step: 1, label: "phase °" })
        .on("change", refresh);

      // --- Path --- the centreline this wave is swept along. Editing is a double-click on the
      // ribbon itself, so this is only the way in from the panel and the way back out; the shape is
      // authored by dragging, not by typing numbers.
      const pathF = sf.addFolder({ title: "Path", expanded: true });
      pathF
        .addButton({ title: wave.path ? "Edit path (or double-click it)" : "Add a path" })
        .on("click", () => {
          void this.renderer.setPathEditMode(index);
          this.scheduleRebuild();
        });
      if (wave.path) {
        // Stable title: hints are keyed by the rendered button text, so a point count in it would
        // never match. The count is not worth a row of its own — the handles on the canvas are it.
        pathF.addButton({ title: "Clear path" }).on("click", () => {
          this.renderer.clearPath(index);
          this.scheduleRebuild();
        });
      }
      // --- Radial --- fan the ribbon into a plume from a source point; the combed fibers then read
      // as the individual radial strands. Inert until "fan amount" is dialled up (RADIAL off at 0).
      const raF = sf.addFolder({ title: "Radial", expanded: true });
      raF
        .addBinding(wave, "radialAmount", { min: 0, max: 1, step: 0.01, label: "fan amount" })
        .on("change", refresh);
      raF
        .addBinding(wave, "radialArc", { min: 0, max: 360, step: 1, label: "arc °" })
        .on("change", refresh);
      raF
        .addBinding(wave, "radialSpread", { min: 0, max: 3, step: 0.01, label: "spread" })
        .on("change", refresh);
      raF
        .addBinding(wave, "radialRadius", { min: 0, max: 500, step: 1, label: "inner radius" })
        .on("change", refresh);
      raF
        .addBinding(wave, "radialCenter", { min: -180, max: 180, step: 1, label: "center °" })
        .on("change", refresh);
      // Cone: lift the fan out of its own plane as it spreads, so the flat plume becomes a trumpet
      // whose strands run down the slant into the throat. 0 = the flat fan.
      raF
        .addBinding(wave, "radialCone", { min: -2, max: 2, step: 0.01, label: "cone" })
        .on("change", refresh);
      // Swirl: the angle advances along the band as well as across it, curling each arm around the
      // throat into a spiral rather than running it straight out.
      raF
        .addBinding(wave, "radialSwirl", { min: -360, max: 360, step: 1, label: "swirl °" })
        .on("change", refresh);
      // This wave's disintegration front, then the dust field it sheds through.
      const diF = this.buildWaveDissolveFolder(sf, wave, refresh);
      const paF = this.buildWaveParticlesFolder(sf, wave, refresh);
      // Order the sub-sections: appearance (finish first — it decides what the palette means — then
      // colour) → shape (displacement, twist) → pose (transform) → advanced (noise bands) → particles
      // → interaction (this wave's reactivity, last — mirrors the global Interaction folder sitting
      // last in the panel). DOM move so blocks stay grouped.
      const waveContent =
        (sf.element.querySelector(":scope > .tp-fldv_c") as HTMLElement | null) ?? sf.element;
      for (const f of [finF, gradF, dispF, twF, hxF, pathF, raF, trF, bandsF, diF, paF, waveIx])
        waveContent.appendChild(f.element);
      // Delete, last in the folder and only when there is something to fall back to — the model
      // keeps at least one wave, so the button would be a no-op on a single-wave config.
      if (cfg.waves.length > 1) {
        const del = sf.addButton({ title: "delete this wave" });
        del.element.classList.add("wv-wave-delete");
        del.on("click", () => this.deleteWave(index));
        waveContent.appendChild(del.element);
      }
    };

    const wavesF = mkFolder("Waves", true);
    // Drag waves in 3D: a box handle per wave (click a handle to select which wave the
    // gizmo moves/rotates). Shared across all waves, so it lives at the section level.
    const waveDragProxy = { edit: this.renderer.isWaveEditMode() };
    wavesF
      .addBinding(waveDragProxy, "edit", { label: "drag waves in 3D" })
      .on("change", async (ev) => {
        await this.renderer.setWaveEditMode(Boolean(ev.value));
        this.scheduleRebuild();
      });
    if (this.renderer.isWaveEditMode()) {
      const gizmoProxy = { mode: this.renderer.getGizmoMode() };
      wavesF
        .addBinding(gizmoProxy, "mode", {
          label: "gizmo",
          options: { move: "translate", rotate: "rotate", resize: "scale" },
        })
        .on("change", (ev) => {
          this.renderer.setGizmoMode(ev.value as GizmoMode);
          this.scheduleRebuild();
        });
    }
    cfg.waves.forEach((wave, i) => buildWaveFolder(wavesF, wave, i));
    if (cfg.waves.length < MAX_WAVES) {
      wavesF.addButton({ title: "+ add wave (offset copy)" }).on("click", () => {
        const last = cfg.waves[cfg.waves.length - 1];
        const clone = structuredClone(last);
        // Exact copy of the last wave, dropped into open frame space (screen-left, camera-relative)
        // so it reads as a distinct second wave instead of sitting hidden on top of it or — for the
        // hero, which already fills the right of the frame — landing off-frame past it. A same-
        // colour copy needs to move a good fraction of the frame to be visible; a world-space nudge
        // toward the wrong side just looks like the first wave got a little thicker. resizeWaves()
        // (via rebuildWaves) clones with no offset; do it here so only a user-initiated add moves
        // (presets/imports keep their authored layout).
        const off = this.renderer.duplicateOffset();
        clone.position = {
          x: last.position.x + off.x,
          y: last.position.y + off.y,
          z: last.position.z,
        };
        cfg.waves.push(clone);
        cfg.waveCount = cfg.waves.length;
        this.rebuildWaves();
      });
    }
    // Reorder the top-level folders, independent of the build order above (which stays grouped by
    // concern). Short meta/setup folders stay near the top (output/canvas, quick actions, presets,
    // then background/camera) so they're always reachable; the tall Waves section sits below them,
    // then the Interaction (reactivity) layer you add last — right below the per-wave interaction it
    // complements — above the rarely-used Lights. Done as a DOM move: appendChild re-appends in order.
    // (Any folder omitted here is left where build() put it, so keep this in sync with the folders.)
    const topOrder = [
      "Output",
      "Actions",
      "Global",
      "Background",
      "Camera",
      "Waves",
      "Post FX",
      "Particles",
      "Interaction",
      "Lights",
    ];
    for (const title of topOrder) {
      const f = this.folders.find((x) => x.title === title);
      if (f) paneContent.appendChild(f.api.element);
    }
    // Studio credit, last thing in the pane so it closes the config the way the title bar opens it.
    // Like the nav on principlestash.com the mark IS the "P" of the name — it carries alt="P" and
    // the text beside it must NOT repeat the letter, so the two read as one phrase either way.
    const credit = document.createElement("a");
    credit.className = "wv-credit";
    credit.href = "https://principlestash.com/";
    credit.target = "_blank";
    credit.rel = "noopener noreferrer";
    const creditMark = document.createElement("img");
    creditMark.src = principleStashMark1x;
    creditMark.srcset = `${principleStashMark2x} 2x, ${principleStashMark3x} 3x`;
    creditMark.alt = "P";
    creditMark.width = 11;
    creditMark.height = 17;
    credit.append("A ", creditMark, "rinciple\u00a0Stash project");
    paneContent.appendChild(credit);
    // Seat the search at the top of the pane content now that all the folders are in place.
    paneContent.insertBefore(search, paneContent.firstChild);
    this.applyIcons();
    // Underline + hover-tooltip the cryptic labels (idempotent per row across rebuilds).
    applyControlHints(this.container);
    if (this.searchQuery) this.applyFilter();
  }

  /** Filter the panel by the search query: hide non-matching rows + empty folders. */
  private applyFilter(): void {
    const q = this.searchQuery.trim().toLowerCase();
    const rows = this.container.querySelectorAll<HTMLElement>(".tp-lblv, .tp-btnv");
    if (!q) {
      rows.forEach((r) => (r.style.display = ""));
      this.container
        .querySelectorAll<HTMLElement>(".tp-fldv")
        .forEach((f) => (f.style.display = ""));
      for (const { title, api } of this.folders)
        api.expanded = this.foldState[title] ?? api.expanded;
      return;
    }
    rows.forEach((r) => {
      const label = (
        r.querySelector(".tp-lblv_l")?.textContent ||
        r.querySelector(".tp-btnv_t")?.textContent ||
        ""
      ).toLowerCase();
      r.style.display = label.includes(q) ? "" : "none";
    });
    for (const { title, api } of this.folders) {
      const el = api.element as HTMLElement;
      const hasVisible = [...el.querySelectorAll<HTMLElement>(".tp-lblv, .tp-btnv")].some(
        (r) => r.style.display !== "none",
      );
      const show = title.toLowerCase().includes(q) || hasVisible;
      el.style.display = show ? "" : "none";
      if (show && hasVisible) api.expanded = true;
    }
  }

  /** Swap leading emojis on buttons for clean monochrome inline SVG icons (post-build). */
  private applyIcons(): void {
    const sw = 1.5;
    const svg = (inner: string): string =>
      `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`;
    const ICONS: Record<string, string> = {
      "🎲": svg(
        '<path d="M1.6 4.6 8 1.2l6.4 3.4L8 8 1.6 4.6Z"/><path d="M1.6 4.6v6.8L8 14.8V8"/><path d="M14.4 4.6v6.8L8 14.8"/>',
      ),
      "🔄": svg('<path d="M13.4 8a5.4 5.4 0 1 1-1.7-3.9"/><path d="M13.8 2.4v3.1h-3.1"/>'),
      "💾": svg('<path d="M8 1.9v7"/><path d="M5.2 6.2 8 9l2.8-2.8"/><path d="M2.6 12.6h10.8"/>'),
      "📂": svg('<path d="M1.9 4.3h4l1.4 1.8h6.8v6.6H1.9z"/>'),
      "📷": svg(
        '<rect x="1.9" y="4.9" width="12.2" height="8.2" rx="1.2"/><circle cx="8" cy="9" r="2.2"/><path d="M5.7 4.9 6.7 3.1h2.6l1 1.8"/>',
      ),
      "🔗": svg(
        '<path d="M6.6 9.4 9.4 6.6"/><path d="M7.3 4.7 8.5 3.5a2.5 2.5 0 0 1 3.6 3.6L10.9 8.3"/><path d="M8.7 11.3 7.5 12.5a2.5 2.5 0 0 1-3.6-3.6L5.1 7.7"/>',
      ),
      "🎬": svg(
        '<circle cx="8" cy="8" r="5"/><circle cx="8" cy="8" r="2.1" fill="currentColor" stroke="none"/>',
      ),
      "⏹": svg(
        '<rect x="3.5" y="3.5" width="9" height="9" rx="1.6" fill="currentColor" stroke="none"/>',
      ),
      "✏": svg(
        '<path d="M2.7 13.3 3.6 9.9 10.4 3.1l2.5 2.5-6.8 6.8-3.4.9Z"/><path d="M9 4.5l2.5 2.5"/>',
      ),
      "🖼": svg(
        '<rect x="2.2" y="3.4" width="11.6" height="9.2" rx="1.4"/><circle cx="5.7" cy="6.6" r="1.15"/><path d="m2.7 11.4 3-3 2.1 1.8 2.5-2.7 3 3.2"/>',
      ),
      "🏄": svg(
        '<rect x="2.3" y="2.3" width="4.7" height="4.7" rx="1"/><rect x="9" y="2.3" width="4.7" height="4.7" rx="1"/><rect x="2.3" y="9" width="4.7" height="4.7" rx="1"/><rect x="9" y="9" width="4.7" height="4.7" rx="1"/>',
      ),
      "✨": svg(
        '<path d="M8 10.2V3.4"/><path d="M4.9 6.5 8 3.4l3.1 3.1"/><path d="M3.2 10.8v1.6a1 1 0 0 0 1 1h7.6a1 1 0 0 0 1-1v-1.6"/>',
      ),
      "⟨⟩": svg(
        '<path d="M5.6 4.7 2.2 8l3.4 3.3"/><path d="M10.4 4.7 13.8 8l-3.4 3.3"/><path d="M9 3.6 7 12.4"/>',
      ),
      "↔": svg(
        '<path d="M8 2.4v11.2" stroke-dasharray="1.4 1.7"/><path d="M3.2 4.8v6.4L6.6 8Z"/><path d="M12.8 4.8v6.4L9.4 8Z"/>',
      ),
      "↕": svg(
        '<path d="M2.4 8h11.2" stroke-dasharray="1.4 1.7"/><path d="M4.8 3.2h6.4L8 6.6Z"/><path d="M4.8 12.8h6.4L8 9.4Z"/>',
      ),
      "⟲": svg(
        '<path d="M3 5.6V3h2.6"/><path d="M10.4 3H13v2.6"/><path d="M13 10.4V13h-2.6"/><path d="M5.6 13H3v-2.6"/>',
      ),
      "🖱": svg('<rect x="4.7" y="2.2" width="6.6" height="11.6" rx="3.3"/><path d="M8 4.4v2.3"/>'),
    };
    injectStyleOnce(
      "wv-icon-style",
      ".wv-ic{display:inline-flex;align-items:center;vertical-align:-2px;margin-right:6px;opacity:0.82}",
    );
    this.container.querySelectorAll(".tp-btnv_t").forEach((el) => {
      const txt = el.textContent ?? "";
      for (const [emoji, icon] of Object.entries(ICONS)) {
        if (txt.startsWith(emoji)) {
          // Strip the matched emoji + any leftover variation selector (U+FE0F) / spaces so only the
          // label text follows the icon.
          (el as HTMLElement).innerHTML =
            `<span class="wv-ic">${icon}</span>${txt.slice(emoji.length).replace(/^[\uFE0F\s]+/, "")}`;
          break;
        }
      }
    });

    // Section (folder) header icons.
    const FOLDERS: Record<string, string> = {
      Output: svg('<path d="M2 3.2h12v9.6H2z"/><path d="M5.2 12.8v1.5M10.8 12.8v1.5M4 14.3h8"/>'),
      Actions: svg('<path d="M8.5 1.6 3 9h3.4L7 14.4 13 7H9.6z"/>'),
      Global: svg(
        '<circle cx="8" cy="8" r="2.1"/><path d="M8 1.7v1.7M8 12.6v1.7M1.7 8h1.7M12.6 8h1.7M3.6 3.6l1.2 1.2M11.2 11.2l1.2 1.2M3.6 12.4l1.2-1.2M11.2 4.8l1.2-1.2"/>',
      ),
      Background: svg(
        '<rect x="2" y="2.8" width="12" height="10.4" rx="1.4"/><circle cx="10.8" cy="5.8" r="1.2"/><path d="m2.5 11 3.2-3.2 2.2 2 1.6-1.5 4 3.7"/>',
      ),
      Camera: svg(
        '<rect x="1.9" y="4.9" width="12.2" height="8.2" rx="1.2"/><circle cx="8" cy="9" r="2.2"/><path d="M5.7 4.9 6.7 3.1h2.6l1 1.8"/>',
      ),
      "Color & Gradient": svg(
        '<rect x="2.2" y="3.6" width="11.6" height="8.8" rx="1.4"/><path d="m2.6 12 5-5 3 2.4 2.8-3"/>',
      ),
      "Noise Bands": svg('<path d="M3 13V8M6.5 13V3.8M10 13V6.4M13.5 13V9.6"/>'),
      Displacement: svg('<path d="M1.8 8c2-4.2 4.2-4.2 6.2 0s4.2 4.2 6.2 0"/>'),
      Transform: svg(
        '<path d="M8 2.4v11.2M2.4 8h11.2M6.3 4.3 8 2.4l1.7 1.9M6.3 11.7 8 13.6l1.7-1.9M4.3 6.3 2.4 8l1.9 1.7M11.7 6.3 13.6 8l-1.9 1.7"/>',
      ),
      Twist: svg('<path d="M13 8a5 5 0 1 1-1.6-3.7"/><path d="M13.2 2.6v3.1h-3.1"/>'),
      // A coil seen side-on: one wire looping twice down the axis. Two crossing strands (the DNA
      // glyph) collapse into a figure-8 at 13px, and more than two loops turn to mush — this holds
      // its shape at the size the panel actually renders. Deliberately unlike the Twist arrow
      // beside it, since the two sections are otherwise easy to confuse.
      Helix: svg('<path d="M4.2 3.4C12 4.1 12 7.5 4.2 8.2 12 8.9 12 12.3 4.2 13"/>'),
      // A plume of spokes fanning up from one point — the radial sweep.
      Radial: svg(
        '<path d="M8 13.6 3.2 6M8 13.6 5.4 4.4M8 13.6 8 3.4M8 13.6 10.6 4.4M8 13.6 12.8 6"/>',
      ),
      Finish: svg('<path d="m8 1.9 1.4 4.1 4.1 1-4.1 1L8 12.1 6.6 8l-4.1-1 4.1-1z"/>'),
      Lights: svg(
        '<circle cx="8" cy="8" r="2.9"/><path d="M8 1.6v1.7M8 12.7v1.7M1.6 8h1.7M12.7 8h1.7M3.6 3.6l1.2 1.2M11.2 11.2l1.2 1.2M3.6 12.4l1.2-1.2M11.2 4.8l1.2-1.2"/>',
      ),
      Waves: svg('<path d="M5.5 2c3 2 3 4 0 6s-3 4 0 6"/><path d="M10.5 2c-3 2-3 4 0 6s3 4 0 6"/>'),
      // A magic wand + sparkle — the post-processing effects layer.
      "Post FX": svg(
        '<path d="M3.2 12.8 10 6"/><path d="M11.8 1.6 12.6 3.2 14.2 4 12.6 4.8 11.8 6.4 11 4.8 9.4 4 11 3.2Z"/>',
      ),
      // A mouse-cursor — the interaction (pointer / scroll / touch reactivity) layer.
      Interaction: svg('<path d="M2.8 2.4 2.8 11.4 5.3 9.1 7.1 13.2 8.9 12.4 7.1 8.4 10.6 8.4Z"/>'),
      // A scatter of dust motes — the particle layer.
      Particles: svg(
        '<circle cx="4" cy="5.4" r=".95" fill="currentColor" stroke="none"/><circle cx="8.4" cy="3.4" r=".95" fill="currentColor" stroke="none"/><circle cx="12" cy="6.2" r=".95" fill="currentColor" stroke="none"/><circle cx="5.8" cy="9.4" r=".95" fill="currentColor" stroke="none"/><circle cx="11.2" cy="10.8" r=".95" fill="currentColor" stroke="none"/><circle cx="3.4" cy="12.4" r=".95" fill="currentColor" stroke="none"/>',
      ),
    };
    this.container.querySelectorAll(".tp-fldv_t").forEach((el) => {
      const txt = (el.textContent ?? "").trim();
      const icon = FOLDERS[txt];
      if (icon && !el.querySelector(".wv-ic")) {
        (el as HTMLElement).innerHTML = `<span class="wv-ic">${icon}</span>${txt}`;
      }
    });
  }
}
