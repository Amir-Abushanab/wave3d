---
"@wave3d/core": patch
---

The first frame no longer waits on its shaders to link. On a cold shader cache (a first visit, a browser or driver update) the WebGL renderer's first frame waited for every program to link and held the page's frames: with the Principle Stash hero's config, about 0.8 s of blocked thread and a 0.85–0.9 s freeze on a fast Mac. `createWave` (and `<wave-3d>`) now construct the renderer with a new `precompile` option: the renderer holds its first frame while `init()` runs the composer once with a renderer that only records each draw (so every pass sets its material up as for a real frame), then compiles exactly those programs with `compileAsync` (`KHR_parallel_shader_compile`). Blocked time drops to about 0.25 s and the worst frame to 0.36–0.48 s; what's left is the browser building its Metal draw states at the first draw. A renderer constructed directly draws at once, as before. The frame drawn is pixel-identical.
