/**
 * The upgrade awaits the engine, then the backend, then the renderer's `init()`, and a `destroy()`
 * can land in any of those gaps: an element that disconnects, an effect that cleans up. After one,
 * no renderer may be built, and one already built is disposed exactly once. A config set while
 * the backend loads has to reach the renderer that gets built.
 *
 * A stand-in engine records what it builds, so this runs in node with a bare object for the
 * container and nothing drawing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StudioConfig } from "../config/model";
import { createWaveImpl, noGpuBackend, type GpuLoader, type WaveOptions } from "./createWave";

type Gpu = Awaited<ReturnType<GpuLoader>>;

function deferred<T = void>(): { promise: Promise<T>; resolve(value: T): void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** Let every continuation that is ready run: all the shell has pending, short of a timer. */
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

/** Every renderer the stand-in engine built, in order. */
let built: FakeRenderer[] = [];
/** When set, `init()` waits for it, as the WebGPU backend's does. The WebGL one returns at once. */
let initGate: Promise<void> | undefined;

class FakeRenderer {
  /** Whether its canvas is still in the container. */
  onPage = true;
  readonly renderer = {
    domElement: {
      addEventListener() {},
      removeEventListener() {},
      remove: () => {
        this.onPage = false;
      },
    },
  };
  config: Partial<StudioConfig>;
  initialised = false;
  /** One entry per dispose, saying whether `init()` had settled by then. */
  disposals: string[] = [];
  constructor(_container: HTMLElement, config: StudioConfig) {
    this.config = config;
    built.push(this);
  }
  async init(): Promise<void> {
    await initGate;
    this.initialised = true;
  }
  start(): void {}
  getConfig(): Partial<StudioConfig> {
    return this.config;
  }
  setConfig(config: Partial<StudioConfig>): void {
    this.config = config;
  }
  refreshPlayback(): void {}
  setInteractionInput(): void {}
  enableTilt(): Promise<boolean> {
    return Promise.resolve(false);
  }
  dispose(): void {
    this.disposals.push(this.initialised ? "after init" : "during init");
    this.renderer.domElement.remove();
  }
}

const core = {
  createDefaultConfig: () => ({ background: "#default" }),
  WaveRenderer: FakeRenderer,
};
const loadCore = (() => Promise.resolve(core)) as unknown as Parameters<typeof createWaveImpl>[0];
const gpuModule = { WaveRendererGPU: FakeRenderer } as unknown as Gpu;

/** Just enough container for the shell: no SSR poster, and a position already set. */
const container = { style: {}, querySelector: () => null } as unknown as HTMLElement;

function mount(options: WaveOptions = {}, loadGpu: GpuLoader = noGpuBackend) {
  return createWaveImpl(
    loadCore,
    loadGpu,
    container,
    {},
    {
      webgl: "force", // no GL probe in node
      lazy: false,
      ...options,
    },
  );
}

beforeEach(() => {
  built = [];
  initGate = undefined;
  vi.stubGlobal("getComputedStyle", () => ({ position: "relative" }));
});
afterEach(() => vi.unstubAllGlobals());

describe("createWave: a destroy while the upgrade is under way", () => {
  it("builds no renderer when the backend arrives after it", async () => {
    const gpu = deferred<Gpu>();
    const handle = mount({ backend: "webgpu" }, () => gpu.promise);
    await settle(); // the engine is in, the backend chunk is still on its way
    handle.destroy();
    gpu.resolve(gpuModule);
    await settle();
    expect(built).toHaveLength(0);
    expect(handle.renderer).toBeNull();
  });

  it("disposes a renderer that was still starting once its init settles, and only once", async () => {
    const init = deferred();
    initGate = init.promise;
    const handle = mount();
    await settle();
    expect(built).toHaveLength(1); // built, its init still running
    handle.destroy();
    expect(handle.renderer).toBeNull();
    expect(built[0]?.onPage).toBe(false); // off the page at once, though not disposed yet
    expect(built[0]?.disposals).toEqual([]);
    init.resolve();
    await settle();
    expect(built).toHaveLength(1);
    expect(built[0]?.disposals).toEqual(["after init"]);
    expect(handle.state).not.toBe("running");
  });

  it("still disposes the renderer of an upgrade that finished first", async () => {
    const handle = mount();
    await settle();
    expect(handle.state).toBe("running");
    handle.destroy();
    expect(built[0]?.disposals).toEqual(["after init"]);
  });
});

describe("createWave: a config set while the backend loads", () => {
  it("reaches the renderer that gets built", async () => {
    const gpu = deferred<Gpu>();
    const handle = mount({ backend: "webgpu" }, () => gpu.promise);
    await settle();
    handle.set({ background: "#late" });
    handle.pause();
    gpu.resolve(gpuModule);
    await settle();
    expect(built).toHaveLength(1);
    expect(built[0]?.config).toMatchObject({ background: "#late", paused: true });
  });
});
