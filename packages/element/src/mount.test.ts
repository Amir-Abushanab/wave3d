// @vitest-environment jsdom
/**
 * `<wave-3d>` mounts in steps that wait: its config (a `preset` import, a `src` fetch), then the
 * engine, then the renderer's start. The element can disconnect, reconnect or get a new config
 * during any of them, and whatever happens it has at most one renderer, none once it has
 * disconnected, and the config it was given last.
 *
 * A stand-in engine, put in through core's `loadCore` seam, builds a renderer that appends a
 * canvas and removes it on dispose, as the real one does. `src` fetches are answered by hand.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WaveOptions } from "@wave3d/core";
import type { Wave3DElement } from "./index";
import "./index"; // defines <wave-3d>, with the stand-in engine mocked in below

const engine = vi.hoisted(() => ({
  /** Every renderer the stand-in engine built, in order. */
  built: [] as Array<{ config: Record<string, unknown>; disposals: string[] }>,
  /** When set, a renderer's `init()` waits for it. */
  initGate: undefined as Promise<void> | undefined,
}));

vi.mock("@wave3d/core", async (importOriginal) => {
  const core = await importOriginal<typeof import("@wave3d/core")>();
  class FakeRenderer {
    readonly renderer: { domElement: HTMLCanvasElement };
    config: Record<string, unknown>;
    initialised = false;
    /** One entry per dispose, saying whether `init()` had settled by then. */
    disposals: string[] = [];
    constructor(container: HTMLElement, config: Record<string, unknown>) {
      const canvas = container.ownerDocument.createElement("canvas");
      container.append(canvas);
      this.renderer = { domElement: canvas };
      this.config = config;
      engine.built.push(this);
    }
    async init(): Promise<void> {
      await engine.initGate;
      this.initialised = true;
    }
    start(): void {}
    getConfig(): Record<string, unknown> {
      return this.config;
    }
    setConfig(config: Record<string, unknown>): void {
      this.config = config;
    }
    refreshPlayback(): void {}
    dispose(): void {
      this.disposals.push(this.initialised ? "after init" : "during init");
      this.renderer.domElement.remove();
    }
  }
  const fakeCore = { createDefaultConfig: () => ({}), WaveRenderer: FakeRenderer };
  const loadCore = (() => Promise.resolve(fakeCore)) as unknown as WaveOptions["loadCore"];
  const createWave: typeof core.createWave = (container, config, options) =>
    core.createWave(container, config, { ...options, loadCore });
  return { ...core, createWave };
});

const GIF = "data:image/gif;base64,R0lGODlhAQABAAAAACw=";

/** An element that goes live as soon as it can: no GL probe (jsdom has no WebGL), no lazy wait. */
function wave(attributes: Record<string, string> = {}): Wave3DElement {
  const el = document.createElement("wave-3d") as Wave3DElement;
  el.setAttribute("webgl", "force");
  el.setAttribute("lazy", "false");
  for (const [name, value] of Object.entries(attributes)) el.setAttribute(name, value);
  return el;
}

/** A server-rendered poster for the element to adopt. */
function ssrPoster(el: Element): HTMLImageElement {
  const img = document.createElement("img");
  img.setAttribute("data-wave3d-poster", "");
  img.src = GIF;
  el.append(img);
  return img;
}

const live = () => engine.built.filter((r) => r.disposals.length === 0);
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

/** `src` fetches still waiting for an answer. */
let fetches: Array<{ url: string; answer(json: unknown): void }> = [];
const asked = (url: string): boolean => fetches.some((f) => f.url === url);

/** Answer every fetch of `url` so far, once there is one, and let the element act on it. */
async function answer(url: string, json: unknown): Promise<void> {
  await vi.waitFor(() => expect(asked(url)).toBe(true));
  for (const fetched of fetches.filter((f) => f.url === url)) fetched.answer(json);
  fetches = fetches.filter((f) => f.url !== url);
  await settle();
}

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    (url: string) =>
      new Promise((resolve) => {
        fetches.push({ url, answer: (json) => resolve({ json: () => Promise.resolve(json) }) });
      }),
  );
});

afterEach(() => {
  document.body.replaceChildren();
  engine.built = [];
  engine.initGate = undefined;
  fetches = [];
  vi.unstubAllGlobals();
});

describe("<wave-3d> disconnected while it mounts", () => {
  it("builds no renderer when its config resolves after the disconnect", async () => {
    const el = wave({ src: "/a.json" });
    document.body.append(el);
    el.remove();
    await answer("/a.json", { background: "#a" });
    expect(engine.built).toHaveLength(0);
    expect(el.handle).toBeNull();
  });

  it("disposes a renderer that was still starting, once its start settles", async () => {
    let start!: () => void;
    engine.initGate = new Promise((r) => {
      start = r;
    });
    const el = wave();
    document.body.append(el);
    await vi.waitFor(() => expect(engine.built).toHaveLength(1));
    el.remove();
    start();
    await settle();
    expect(engine.built[0]?.disposals).toEqual(["after init"]);
    expect(el.querySelectorAll("canvas")).toHaveLength(0);
  });
});

describe("<wave-3d> reconnected while it mounts", () => {
  it("has one renderer and one canvas, and none after the next disconnect", async () => {
    const el = wave({ src: "/a.json" });
    document.body.append(el);
    el.remove();
    document.body.append(el);
    await answer("/a.json", { background: "#a" }); // both connects asked for it
    await vi.waitFor(() => expect(el.handle?.state).toBe("running"));
    expect(live()).toHaveLength(1);
    expect(el.querySelectorAll("canvas")).toHaveLength(1);
    el.remove();
    expect(live()).toHaveLength(0);
    expect(el.querySelectorAll("canvas")).toHaveLength(0);
  });

  it("has one renderer after a move in the same task it connected in", async () => {
    const el = wave();
    const box = document.createElement("div");
    document.body.append(el, box);
    box.append(el);
    await vi.waitFor(() => expect(el.handle?.state).toBe("running"));
    await settle();
    expect(live()).toHaveLength(1);
    expect(el.querySelectorAll("canvas")).toHaveLength(1);
  });
});

describe("<wave-3d> config changes while it resolves one", () => {
  it("keeps one renderer and the last config when an older change answers last", async () => {
    const el = wave({ src: "/start.json" });
    document.body.append(el);
    await answer("/start.json", { background: "#start" });
    await vi.waitFor(() => expect(el.handle?.state).toBe("running"));
    el.setAttribute("src", "/slow.json");
    await vi.waitFor(() => expect(asked("/slow.json")).toBe(true)); // that update is under way
    el.setAttribute("src", "/fast.json");
    await answer("/fast.json", { background: "#fast" });
    await answer("/slow.json", { background: "#slow" });
    expect(live()).toHaveLength(1);
    expect(live()[0]?.config.background).toBe("#fast");
  });

  it("applies a change made before its first config had resolved", async () => {
    const el = wave({ src: "/first.json" });
    document.body.append(el);
    el.setAttribute("src", "/second.json");
    await answer("/first.json", { background: "#first" });
    await answer("/second.json", { background: "#second" });
    await vi.waitFor(() => expect(live()[0]?.config.background).toBe("#second"));
    expect(live()).toHaveLength(1);
  });
});

describe("<wave-3d> server-rendered poster across a reconnect", () => {
  it("is still there, and showing, after the element reconnects", async () => {
    const el = wave({ webgl: "off" });
    const img = ssrPoster(el);
    document.body.append(el);
    await vi.waitFor(() => expect(el.handle).not.toBeNull());
    el.remove();
    document.body.append(el);
    await vi.waitFor(() => expect(el.handle).not.toBeNull());
    expect(el.querySelector("img[data-wave3d-poster]")).toBe(img);
    expect(img.style.visibility).toBe("visible");
  });

  it("isn't hidden by a fade the last mount started", async () => {
    const el = wave({ "fade-ms": "60" });
    const img = ssrPoster(el);
    document.body.append(el);
    await vi.waitFor(() => expect(img.style.opacity).toBe("0")); // the crossfade has begun
    engine.initGate = new Promise(() => {}); // the next renderer never starts: the poster must stay
    el.remove();
    document.body.append(el);
    await new Promise((r) => setTimeout(r, 150)); // past the old fade's end
    expect(el.querySelector("img[data-wave3d-poster]")).toBe(img);
    expect(img.style.opacity).toBe("1");
    expect(img.style.visibility).toBe("visible");
  });
});
