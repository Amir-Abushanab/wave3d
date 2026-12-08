// @vitest-environment jsdom
/**
 * `<Wave3D>` pushes every config to its handle, and one that names a preset as a string waits for
 * the presets chunk first. The newest config has to win even when it needed no wait and so got
 * there first, and nothing may reach a handle that has been destroyed.
 *
 * A stand-in `createWave` records what it is given, and the presets chunk loads only when the test
 * says so.
 */
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Wave3D } from "./index";

type Config = { background?: string };

const stand = vi.hoisted(() => {
  let load!: () => void;
  const loaded = new Promise<void>((r) => {
    load = r;
  });
  const state = {
    /** Every handle made, with each config it was given: the one it was made with, then sets. */
    handles: [] as Array<{ configs: Config[]; destroyed: boolean }>,
    loaded,
    load,
    /** Stands in for `createWave`, recording what its handle is given. */
    createWave(_container: HTMLElement, config: Config) {
      const handle = {
        configs: [config],
        destroyed: false,
        set(next: Config) {
          if (handle.destroyed) throw new Error("set() on a destroyed handle");
          handle.configs.push(next);
        },
        destroy() {
          handle.destroyed = true;
        },
      };
      state.handles.push(handle);
      return handle;
    },
  };
  return state;
});

vi.mock("@wave3d/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@wave3d/core")>()),
  createWave: stand.createWave,
}));

vi.mock("@wave3d/core/presets", async (importOriginal) => {
  await stand.loaded; // the presets chunk is on its way until a test lets it land
  return importOriginal();
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
beforeEach(() => {
  root = createRoot(document.createElement("div"));
});
afterEach(() => {
  act(() => root.unmount());
  stand.handles = [];
});

/** Let the presets chunk land, and the wrapper act on it. */
async function loadPresets(): Promise<void> {
  stand.load();
  await act(async () => {
    await import("@wave3d/core/presets"); // the same chunk the wrapper waits for, now loading
    await new Promise((r) => setTimeout(r, 0));
  });
}

const last = (configs: Config[]) => configs[configs.length - 1];

describe("<Wave3D> config pushes", () => {
  it("keeps a newer config over a string preset that finished loading after it", async () => {
    act(() => root.render(<Wave3D preset="Hero" />));
    act(() => root.render(<Wave3D config={{ background: "#newer" }} />));
    await loadPresets();
    expect(stand.handles).toHaveLength(1);
    expect(last(stand.handles[0]!.configs)?.background).toBe("#newer");
  });

  it("sets a string preset on the live handle only, under StrictMode's double mount", async () => {
    act(() =>
      root.render(
        <StrictMode>
          <Wave3D preset="Hero" />
        </StrictMode>,
      ),
    );
    await loadPresets(); // a set() on the destroyed first handle would throw
    const live = stand.handles.filter((h) => !h.destroyed);
    expect(stand.handles).toHaveLength(2);
    expect(live).toHaveLength(1);
    expect(live[0]!.configs.length).toBeGreaterThan(1); // the preset landed on it
  });
});
