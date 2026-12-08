// @vitest-environment jsdom
/**
 * The element's defaults (`display: block`, `position: relative`) live in a `:host` rule of a
 * closed shadow root of its own, the weakest place an author stylesheet can put them: any rule the
 * page writes for the element beats them, layered and zero-specificity ones included. A page hides
 * `<wave-3d>` with its own CSS to hold back the lazy start, so that has to work.
 *
 * jsdom resolves the whole cascade, shadow trees, `@layer` and adopted sheets included, so these
 * read the computed style the way a browser does. `webgl="off"` keeps every element a poster: no
 * engine import and no GL probe.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { register, Wave3DElement } from "./index";

const GIF = "data:image/gif;base64,R0lGODlhAQABAAAAACw=";

function wave(tag = "wave-3d"): Wave3DElement {
  const el = document.createElement(tag) as Wave3DElement;
  el.setAttribute("webgl", "off");
  return el;
}

/** A second document with a window of its own. Only this document's registry defines the element,
 *  so an element meant for the frame is made here and moved in, as a page would. */
function frame(): Window & typeof globalThis {
  const iframe = document.createElement("iframe");
  document.body.append(iframe);
  return iframe.contentWindow as Window & typeof globalThis;
}

function pageStyle(css: string): void {
  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);
}

const computed = (el: Element): CSSStyleDeclaration =>
  (el.ownerDocument.defaultView ?? window).getComputedStyle(el);

afterEach(() => {
  document.head.replaceChildren();
  document.body.replaceChildren();
  document.body.className = "";
});

describe("<wave-3d> display", () => {
  it("is a block when nothing styles it, with no inline display", () => {
    const el = wave();
    document.body.append(el);
    expect(computed(el).display).toBe("block");
    expect(el.style.display).toBe("");
    expect(document.adoptedStyleSheets).toHaveLength(0); // nothing put in the page's own sheets
  });

  it("loses to a page stylesheet that hides it, from the moment it connects", () => {
    pageStyle("wave-3d { display: none }");
    const el = wave();
    document.body.append(el);
    expect(computed(el).display).toBe("none");
    expect(el.style.display).toBe("");
  });

  it("follows a stylesheet that holds it back until its panel is ready", () => {
    pageStyle(".panel:not([data-ready]) wave-3d { display: none }");
    const panel = document.createElement("div");
    panel.className = "panel";
    const el = wave();
    panel.append(el);
    document.body.append(panel);
    expect(computed(el).display).toBe("none");
    panel.setAttribute("data-ready", "");
    expect(computed(el).display).toBe("block");
  });

  it.each([
    ["a rule in a cascade layer", "@layer utilities { .hidden { display: none } }"],
    ["a rule of zero specificity", ":where(wave-3d) { display: none }"],
  ])("loses to %s too", (_, css) => {
    pageStyle(css);
    const el = wave();
    el.className = "hidden";
    document.body.append(el);
    expect(computed(el).display).toBe("none");
  });

  it("leaves a display the page set inline alone", () => {
    const el = wave();
    el.style.display = "flex";
    document.body.append(el);
    expect(el.style.display).toBe("flex");
    expect(computed(el).display).toBe("flex");
  });

  it("leaves the hidden attribute to the browser", () => {
    const hidden = wave();
    hidden.setAttribute("hidden", "");
    const untilFound = wave();
    untilFound.setAttribute("hidden", "until-found");
    document.body.append(hidden, untilFound);
    expect(computed(hidden).display).toBe("none");
    // The browser hides this one with content-visibility, which needs the block box.
    expect(computed(untilFound).display).toBe("block");
  });

  it("works inside another component's shadow root, whose own styles still win", () => {
    const outer = document.createElement("div");
    const root = outer.attachShadow({ mode: "open" });
    const el = wave();
    root.append(el);
    document.body.append(outer);
    expect(computed(el).display).toBe("block");
    const sheet = new CSSStyleSheet();
    sheet.replaceSync("wave-3d { display: none }");
    root.adoptedStyleSheets = [sheet];
    expect(computed(el).display).toBe("none");
  });

  it("keeps what it renders in the light DOM", async () => {
    const el = wave();
    el.setAttribute("poster", GIF);
    document.body.append(el);
    expect(el.shadowRoot).toBeNull();
    await vi.waitFor(() => expect(el.querySelector("img[data-wave3d-poster]")).not.toBeNull());
  });

  it("is a block again after it moves to another document", () => {
    const el = wave();
    document.body.append(el);
    frame().document.body.append(el);
    expect(computed(el).display).toBe("block");
    expect(el.style.display).toBe("");
  });

  it("falls back to the inline default without constructable stylesheets", () => {
    const view = frame();
    // What a browser without them (Safari before 16.4) offers: no `adoptedStyleSheets` to set.
    delete (view.ShadowRoot.prototype as Partial<ShadowRoot>).adoptedStyleSheets;
    const el = wave();
    view.document.body.append(el);
    expect(el.style.display).toBe("block");
    expect(computed(el).display).toBe("block");
  });

  it("falls back to the inline default when the element already has a shadow root", () => {
    const el = wave();
    const declared = el.attachShadow({ mode: "open" }); // as a declarative one in the markup would
    document.body.append(el);
    expect(el.shadowRoot).toBe(declared);
    expect(el.style.display).toBe("block");
    expect(computed(el).display).toBe("block");
  });
});

describe("<wave-3d> position", () => {
  it("is relative without an inline position, with the poster still over it", async () => {
    const el = wave();
    el.setAttribute("poster", GIF);
    document.body.append(el);
    await vi.waitFor(() => expect(el.handle).not.toBeNull());
    expect(computed(el).position).toBe("relative");
    expect(el.style.position).toBe("");
    const poster = el.querySelector("img[data-wave3d-poster]");
    expect(poster && computed(poster).position).toBe("absolute");
  });

  it("follows the page's position, set before or after it mounts", async () => {
    pageStyle("wave-3d.abs { position: absolute } .pinned wave-3d { position: fixed }");
    const early = wave();
    early.className = "abs";
    const late = wave();
    document.body.append(early, late);
    await vi.waitFor(() => expect(early.handle && late.handle).toBeTruthy());
    expect(computed(early).position).toBe("absolute");
    expect(computed(late).position).toBe("relative");
    document.body.className = "pinned";
    expect(computed(late).position).toBe("fixed");
    expect(late.style.position).toBe("");
  });
});

describe("register()", () => {
  it("defines another tag as a subclass with the same defaults", () => {
    register("my-wave");
    expect(customElements.get("my-wave")?.prototype).toBeInstanceOf(Wave3DElement);
    const el = wave("my-wave");
    document.body.append(el);
    expect(el).toBeInstanceOf(Wave3DElement);
    expect(computed(el).display).toBe("block");
    expect(el.style.display).toBe("");
  });

  it("returns quietly for a tag that already holds the element", () => {
    expect(() => {
      register("again-wave");
      register("again-wave");
      register();
      register("wave-3d");
    }).not.toThrow();
    expect(customElements.get("wave-3d")).toBe(Wave3DElement);
  });

  it("counts a tag defined by another copy of the package as its own", () => {
    const brand = Symbol.for("@wave3d/element"); // what every copy's element class carries
    customElements.define(
      "copied-wave",
      class extends HTMLElement {
        static [brand] = true;
      },
    );
    expect(() => register("copied-wave")).not.toThrow();
  });

  it("says so when an unrelated element holds the tag", () => {
    customElements.define("taken-tag", class extends HTMLElement {});
    expect(() => register("taken-tag")).toThrow(
      'register("taken-tag"): <taken-tag> is already defined by another element.',
    );
  });
});
