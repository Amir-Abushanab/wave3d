---
"@wave3d/core": patch
---

`destroy()` during an upgrade cleans up properly. A destroy while the backend was loading built a renderer anyway once it arrived (a canvas and a WebGL context in the detached container, disposed a moment later); now nothing is built. A destroy during the renderer's `init()` threw an unhandled `TypeError: Cannot read properties of null (reading 'dispose')`; that renderer now leaves the page at once and is disposed once its init settles. A `set()`, `setLights()` or `pause()` made while the backend loaded is now in the renderer's first config instead of being dropped. An adopted SSR poster (`<img data-wave3d-poster>`) now stays in place, showing, when the shell is destroyed, rather than being removed, so a reconnected `<wave-3d>` or React StrictMode's second mount still has it, and a fade that a destroyed mount started can no longer hide it.
