// @vitest-environment jsdom
/**
 * The element's default `display: block` has to come from a stylesheet rule the page can override,
 * not from an inline style. A page hides `<wave-3d>` with its own CSS to hold back the lazy start
 * (the shell waits for the element to have a box), and an inline style beat that rule. jsdom
 * resolves adopted stylesheets in getComputedStyle, so these assert the computed display.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Wave3DElement } from "./index";

/** `webgl="off"` keeps the shell a poster, so nothing here reaches for WebGL. */
function mount(parent: Node = document.body, attrs: Record<string, string> = {}, tag = "wave-3d") {
  const el = document.createElement(tag);
  el.setAttribute("webgl", "off");
  for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value);
  parent.appendChild(el);
  return el;
}

function addPageStyle(css: string): void {
  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);
}

const display = (el: Element) => getComputedStyle(el).display;

afterEach(() => {
  document.head.replaceChildren();
  document.body.replaceChildren();
  document.adoptedStyleSheets = [];
  vi.unstubAllGlobals();
});

describe("<wave-3d> default display", () => {
  it("is block with no author styles, and writes no inline style", () => {
    const el = mount();
    expect(display(el)).toBe("block");
    expect(el.style.display).toBe("");
  });

  it("loses to the page's stylesheet once connected", () => {
    addPageStyle(".panel:not([data-ready]) wave-3d { display: none }");
    const panel = document.createElement("div");
    panel.className = "panel";
    document.body.append(panel);
    const held = mount(panel);
    expect(display(held)).toBe("none");
    panel.setAttribute("data-ready", "");
    expect(display(held)).toBe("block");

    addPageStyle("wave-3d { display: none }");
    expect(display(mount())).toBe("none");
  });

  it("loses to a zero-specificity rule in a sheet the page adopted", () => {
    const page = new CSSStyleSheet();
    page.replaceSync(":where(wave-3d) { display: none }");
    document.adoptedStyleSheets = [page];
    const el = mount();
    expect(document.adoptedStyleSheets.at(-1)).toBe(page);
    expect(display(el)).toBe("none");
  });

  it("keeps a display the page set inline", () => {
    expect(display(mount(document.body, { style: "display: flex" }))).toBe("flex");
  });

  it("leaves the hidden attribute to the browser", () => {
    expect(display(mount(document.body, { hidden: "" }))).toBe("none");
    expect(display(mount(document.body, { hidden: "until-found" }))).toBe("block");
  });

  it("adopts one sheet per root, into a component's shadow root too", () => {
    mount();
    mount();
    expect(document.adoptedStyleSheets).toHaveLength(1);

    const root = document.createElement("div").attachShadow({ mode: "open" });
    document.body.append(root.host);
    const style = document.createElement("style");
    style.textContent = ".off wave-3d { display: none }";
    const off = document.createElement("div");
    off.className = "off";
    root.append(style, off);
    const held = mount(off);
    const shown = mount(root);
    expect(root.adoptedStyleSheets).toHaveLength(1);
    expect(document.adoptedStyleSheets).toHaveLength(1);
    expect(display(held)).toBe("none");
    expect(display(shown)).toBe("block");
  });

  it("re-adopts after the page replaces the root's sheets", () => {
    mount();
    document.adoptedStyleSheets = [];
    expect(display(mount())).toBe("block");
    expect(document.adoptedStyleSheets).toHaveLength(1);
  });

  it("names the tag the element is defined under", () => {
    customElements.define("x-wave", class extends Wave3DElement {});
    addPageStyle(".off x-wave { display: none }");
    const off = document.createElement("div");
    off.className = "off";
    document.body.append(off);
    expect(display(mount(document.body, {}, "x-wave"))).toBe("block");
    expect(display(mount(off, {}, "x-wave"))).toBe("none");
  });

  it("falls back to an inline display without constructable stylesheets", () => {
    vi.stubGlobal("CSSStyleSheet", undefined);
    const el = mount();
    expect(el.style.display).toBe("block");
    expect(display(el)).toBe("block");
    expect(mount(document.body, { style: "display: flex" }).style.display).toBe("flex");
  });
});
