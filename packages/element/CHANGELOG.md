# @wave3d/element

## 0.11.7

### Patch Changes

- Updated dependencies [[`905cc89`](https://github.com/Amir-Abushanab/wave3d/commit/905cc899b2076eddb454fe47c838625128d197b3)]:
  - @wave3d/core@0.11.7

## 0.11.6

### Patch Changes

- [#51](https://github.com/Amir-Abushanab/wave3d/pull/51) [`e637e9a`](https://github.com/Amir-Abushanab/wave3d/commit/e637e9a42a21d7935fff39cd5994e5c46bc60be1) Thanks [@Amir-Abushanab](https://github.com/Amir-Abushanab)! - `<wave-3d>` no longer mounts twice. Removed and re-added while its config was still resolving (a `preset` import, a `src` fetch, or only the microtask its mount awaits, so a move in the same task it connected in was enough), it ran both mounts: two renderers and two canvases in one element, and the first renderer leaked, still alive after the element disconnected. A mount that resolves after a disconnect or a newer connect is now dropped, so an element has at most one renderer and none once it has disconnected. Config changes keep their order too: an update whose `src` answers after a newer change's no longer lands over it, and a `config`, `preset` or `src` change made before the first config had resolved is applied once the element mounts instead of being lost.
- Updated dependencies [[`e637e9a`](https://github.com/Amir-Abushanab/wave3d/commit/e637e9a42a21d7935fff39cd5994e5c46bc60be1)]:
  - @wave3d/core@0.11.6

## 0.11.5

### Patch Changes

- [#49](https://github.com/Amir-Abushanab/wave3d/pull/49) [`e657278`](https://github.com/Amir-Abushanab/wave3d/commit/e657278f788ab185a4c0f782585fd01dbc61302a) Thanks [@Amir-Abushanab](https://github.com/Amir-Abushanab)! - Docs: the agent skill and the element's README note that `<wave-3d>`'s `display: block` and `position: relative` are `:host` rules any page CSS overrides, that `hidden` hides it, and that an inline `display` beats every stylesheet, so a page whose CSS has to hide the element should set `display: block` in its stylesheet instead. The README's example now carries the inline `display:block` the other snippets have, which sizes the element before its script defines it.
- Updated dependencies [[`e657278`](https://github.com/Amir-Abushanab/wave3d/commit/e657278f788ab185a4c0f782585fd01dbc61302a)]:
  - @wave3d/core@0.11.5

## 0.11.4

### Patch Changes

- [#47](https://github.com/Amir-Abushanab/wave3d/pull/47) [`d1a2226`](https://github.com/Amir-Abushanab/wave3d/commit/d1a22261116cedc784fb434900f2e24cf20a541b) Thanks [@Amir-Abushanab](https://github.com/Amir-Abushanab)! - `<wave-3d>`'s defaults now come from a `:host` rule in a closed shadow root of its own, so every page rule for the element wins over them. That includes a rule in an `@layer` (Tailwind 4's `hidden`) or one of zero specificity, both of which 0.11.3's document-level `:where()` rule still beat. The shadow root holds a single `<slot>`: everything the element renders stays in its light DOM, `el.shadowRoot` is still null, and the element, its canvas and its poster lay out exactly as before. The same rule sets `position: relative`, so the shell no longer writes an inline `position` onto the element, and the page can change it at any time. Where there are no constructable stylesheets, or the markup already gave the element a shadow root, the inline `display: block` stays as the fallback.

- [#47](https://github.com/Amir-Abushanab/wave3d/pull/47) [`d1a2226`](https://github.com/Amir-Abushanab/wave3d/commit/d1a22261116cedc784fb434900f2e24cf20a541b) Thanks [@Amir-Abushanab](https://github.com/Amir-Abushanab)! - `register("my-wave")` works. It threw `NotSupportedError`, because importing the package had already defined the same constructor as `<wave-3d>`; every other tag now gets a subclass of its own. Registering a tag again returns quietly, also when another copy of the package defined it, and a tag held by an unrelated element throws an error that says so.
- Updated dependencies []:
  - @wave3d/core@0.11.4

## 0.11.3

### Patch Changes

- [#45](https://github.com/Amir-Abushanab/wave3d/pull/45) [`492631f`](https://github.com/Amir-Abushanab/wave3d/commit/492631f60a3b126ec092b211cbc747aff94fec2b) Thanks [@Amir-Abushanab](https://github.com/Amir-Abushanab)! - `<wave-3d>` no longer sets `display: block` as an inline style when it connects. An inline style beats every stylesheet rule, so a page could not hide the element, and with it hold back the lazy WebGL start, without `!important`. The default now comes from a zero-specificity `:where(wave-3d)` rule in a constructed stylesheet adopted into the element's document or shadow root, so any rule the page writes for the element wins: `wave-3d { display: none }` keeps it hidden. With no page styles it is still `display: block`, a `display` the page sets inline is still left alone, and the `hidden` attribute now hides it. Browsers without constructable stylesheets (Safari before 16.4) keep the old inline default.
- Updated dependencies []:
  - @wave3d/core@0.11.3

## 0.11.2

### Patch Changes

- [#35](https://github.com/Amir-Abushanab/wave3d/pull/35) [`a34ef52`](https://github.com/Amir-Abushanab/wave3d/commit/a34ef52ae01f2e41585acbb59f9ab9c07dd50ae4) Thanks [@Amir-Abushanab](https://github.com/Amir-Abushanab)! - Lights: a screen-bounded `spread`, and `setLights()` for lights that move.

  - **`LightConfig.spread`** (optional, world units) is how far a light reaches measured on the
    screen plane: past that distance from the light's own projection its contribution fades to
    nothing. Absent or 0 is the light as it always was, shaded by angle alone. On the view plane
    rather than in 3D on purpose: a light that follows something on the page (a button, the cursor)
    wants a pool of one on-screen size, and the ribbon's depth under any one spot varies by thousands
    of units across the sheet, so a world-space range would swell, shrink and vanish as the surface
    rolls under it. Both backends; the studio's light folder gets the knob.
  - **`renderer.setLights(lights)` / `handle.setLights(lights)`** replace the scene's lights and push
    only their uniforms, where `set()` re-normalises the whole config, re-pushes every uniform and
    re-seats the camera. Safe to call every frame. Staged before the upgrade. The studio's light
    gizmo now goes through the same method.

- Updated dependencies [[`a34ef52`](https://github.com/Amir-Abushanab/wave3d/commit/a34ef52ae01f2e41585acbb59f9ab9c07dd50ae4)]:
  - @wave3d/core@0.11.2

## 0.11.1

### Patch Changes

- Updated dependencies [[`dcef321`](https://github.com/Amir-Abushanab/wave3d/commit/dcef321dc3b393b37a4f729a0a7e00ae4f50cc38)]:
  - @wave3d/core@0.11.1

## 0.11.0

### Patch Changes

- Updated dependencies [[`daf59ce`](https://github.com/Amir-Abushanab/wave3d/commit/daf59ce6155f50a0aef5e3d45b6d379e7fe3d530), [`4c8a1ac`](https://github.com/Amir-Abushanab/wave3d/commit/4c8a1acd08818df5ff8a5f82c4021a811990b750), [`8fce3d3`](https://github.com/Amir-Abushanab/wave3d/commit/8fce3d38efccc5fb881378d882275171fb6462e1), [`2d93a06`](https://github.com/Amir-Abushanab/wave3d/commit/2d93a06cf281886b39ff6cabf1682110ec5638e5), [`40eb90d`](https://github.com/Amir-Abushanab/wave3d/commit/40eb90d6c1a0729db3932c264f3f1a19a83082d5), [`0d60f25`](https://github.com/Amir-Abushanab/wave3d/commit/0d60f25b59d2b0f2984d3999bac4f72782c6a619), [`28016aa`](https://github.com/Amir-Abushanab/wave3d/commit/28016aa11dee61288c3a5f34bf5a30f95b11c81a), [`8c221fc`](https://github.com/Amir-Abushanab/wave3d/commit/8c221fc8dfaa50c9f58ef54dbfbbc3de69edde71), [`efb4eb0`](https://github.com/Amir-Abushanab/wave3d/commit/efb4eb0c0f12c90630dd79715a21b8fea51676b5), [`7077a27`](https://github.com/Amir-Abushanab/wave3d/commit/7077a279a7624be2f52c38fbfbd676ceac7b3cee), [`b9ebf9f`](https://github.com/Amir-Abushanab/wave3d/commit/b9ebf9fd48f445d0b9ba4eb8519581dfe349f2e9)]:
  - @wave3d/core@0.11.0

## 0.10.0

### Minor Changes

- [#28](https://github.com/Amir-Abushanab/wave3d/pull/28) [`67eebfb`](https://github.com/Amir-Abushanab/wave3d/commit/67eebfb82d6bf0d9946c8caf130eec5b3ef7320a) Thanks [@Amir-Abushanab](https://github.com/Amir-Abushanab)! - Add a `fade-ms` attribute to `<wave-3d>`, exposing the shell's `fadeMs` option (poster→canvas crossfade duration, default 300ms) to the framework-agnostic element. `fade-ms="0"` swaps with no crossfade, which is what you want when the poster and the first live frame already match — a long dissolve between a frozen still and an animating scene is visible precisely because the two are no longer the same frame by the time it ends. Previously only reachable through `createWave`, so element users had no way to tune it.

  Also documents capturing posters at the device pixel ratio they will be displayed at: `snapshot()` returns the canvas backing store, so a headless capture at the default `deviceScaleFactor: 1` produces a poster at half the resolution a 2× display renders the live canvas at, and the handoff shows up as a sharpening.

### Patch Changes

- Updated dependencies []:
  - @wave3d/core@0.10.0

## 0.9.0

### Minor Changes

- [#24](https://github.com/Amir-Abushanab/wave3d/pull/24) [`cf7b331`](https://github.com/Amir-Abushanab/wave3d/commit/cf7b331189fd34e3bcc2071e85186819b2fa6e51) Thanks [@Amir-Abushanab](https://github.com/Amir-Abushanab)! - Device tilt as an interaction input. `tiltX` / `tiltY` join the binding sources, reading the phone's
  orientation sensor normalized 0..1 the way a ball would roll on the screen and resting at 0.5 in
  whatever pose the reader was already holding — the first reading becomes the neutral centre, and the
  axes are rotated by the screen angle so `tiltX` means "toward the right edge" in every orientation.

  Binding either source is what arms the sensor; a scene that mentions neither attaches no
  `deviceorientation` listener. `SceneConfig.interaction.tilt` tunes it (`range`, `smoothing`,
  `invertX` / `invertY`) and `tilt.pointer` lets tilt stand in for the cursor, so a scene authored
  entirely for `pointerX` / `pointerY` and the per-wave hover field comes alive on a phone without a
  second set of bindings.

  **iOS gets no tilt, on purpose.** Safari gates the sensor behind a modal permission dialog, and
  nothing here opens one — a tilt-bound scene on an iPhone reads 0.5 on both axes and renders exactly
  as it would with no tilt at all. A decorative effect is not worth interrupting a reader for, so tilt
  is an enhancement some phones simply don't get. `enableTilt()` on the renderer / handle / element is
  the explicit opt-in for a page where tilt is the point; `tiltStatus()` reports where the sensor
  stands, and `recenterTilt()` re-takes the neutral pose after a change of grip.

  **The interactivity runtime is now a lazy chunk.** The controller, its listeners, the applier tables
  and the new tilt sensor (~3.8 KB gzipped) used to ship in every bundle, including the scenes that
  never interact; they are now reached through a dynamic import, and the eager core chunk drops from
  46.3 KB to 43.1 KB gzipped. The config predicates the renderer needs synchronously — the ones that
  decide which shader defines compile — moved to `renderer/interactionGates.ts`, and a
  dependency-cruiser rule fails the build if anything in the eager graph imports the runtime again.

  The one behavioural difference: interaction goes live a chunk-fetch after the first frame rather
  than on it. Nothing to react to until a reader moves, so it is invisible in practice —
  `setInteractionInput` calls made in that window are staged and replayed, and `enableTilt()` reports
  false (and starts the fetch) if it somehow lands first.

### Patch Changes

- Updated dependencies [[`96bc785`](https://github.com/Amir-Abushanab/wave3d/commit/96bc785d1ef34e41d57326527efaff91b2293fbe), [`cf7b331`](https://github.com/Amir-Abushanab/wave3d/commit/cf7b331189fd34e3bcc2071e85186819b2fa6e51)]:
  - @wave3d/core@0.9.0

## 0.8.0

### Patch Changes

- Updated dependencies [[`d208e12`](https://github.com/Amir-Abushanab/wave3d/commit/d208e12a799bbf9ad05bdc0d5faf2686f11e2b00), [`d590076`](https://github.com/Amir-Abushanab/wave3d/commit/d590076adf123e1e1bb87550023877948e78fe14), [`3c80b31`](https://github.com/Amir-Abushanab/wave3d/commit/3c80b315e19ce54bea48a5b2e0e5c08d50eee442)]:
  - @wave3d/core@0.8.0

## 0.7.0

### Patch Changes

- Updated dependencies [[`51e9f48`](https://github.com/Amir-Abushanab/wave3d/commit/51e9f480f98da5b7a446115a282ec34355a9e90d), [`51e9f48`](https://github.com/Amir-Abushanab/wave3d/commit/51e9f480f98da5b7a446115a282ec34355a9e90d), [`51e9f48`](https://github.com/Amir-Abushanab/wave3d/commit/51e9f480f98da5b7a446115a282ec34355a9e90d)]:
  - @wave3d/core@0.7.0

## 0.6.0

### Patch Changes

- Updated dependencies [[`1311194`](https://github.com/Amir-Abushanab/wave3d/commit/1311194be433db096950143a11e8dc0df1ac9002), [`1311194`](https://github.com/Amir-Abushanab/wave3d/commit/1311194be433db096950143a11e8dc0df1ac9002), [`1311194`](https://github.com/Amir-Abushanab/wave3d/commit/1311194be433db096950143a11e8dc0df1ac9002), [`c32bef1`](https://github.com/Amir-Abushanab/wave3d/commit/c32bef107c6f68ff2c09447155ebabb982854349), [`1311194`](https://github.com/Amir-Abushanab/wave3d/commit/1311194be433db096950143a11e8dc0df1ac9002), [`6d556f6`](https://github.com/Amir-Abushanab/wave3d/commit/6d556f6a1ca6b72ff4f820d9b795e5a7d478ea0f), [`1311194`](https://github.com/Amir-Abushanab/wave3d/commit/1311194be433db096950143a11e8dc0df1ac9002)]:
  - @wave3d/core@0.6.0

## 0.5.0

### Patch Changes

- Updated dependencies [[`f359f19`](https://github.com/Amir-Abushanab/wave3d/commit/f359f195df6ad75c210213b11496932a52f29711), [`398a825`](https://github.com/Amir-Abushanab/wave3d/commit/398a8258308c3e4ab3528605718d2ad0a694a485)]:
  - @wave3d/core@0.5.0

## 0.4.1

### Patch Changes

- Updated dependencies [[`cb924c7`](https://github.com/Amir-Abushanab/wave3d/commit/cb924c70e29d914cb650143d315d7c33d43edeed)]:
  - @wave3d/core@0.4.1

## 0.4.0

### Patch Changes

- Updated dependencies [[`08b957c`](https://github.com/Amir-Abushanab/wave3d/commit/08b957c3b981920845d68ebf32a9600d87f72715)]:
  - @wave3d/core@0.4.0

## 0.3.0

### Minor Changes

- [#3](https://github.com/Amir-Abushanab/wave3d/pull/3) [`6926a8b`](https://github.com/Amir-Abushanab/wave3d/commit/6926a8b81ddb8c05ccc9461cd89e2b28afaae38d) Thanks [@Amir-Abushanab](https://github.com/Amir-Abushanab)! - Add a `posterFit` option for the poster image's `object-fit`, and **change its default from `"cover"`
  to `"fill"`**.

  The live canvas renders edge-to-edge at the container's aspect, but the poster was hard-coded to
  `object-fit: cover` via an inline style consumers couldn't override — so it cropped, and the
  poster→canvas handoff visibly shifted the wave even when the poster matched the design. `"fill"`
  maps the poster into the box exactly like the canvas, so a poster captured at the container's aspect
  now hands off with no jump. Override with `posterFit: "cover" | "contain" | "fill"` (`@wave3d/core`
  option, `@wave3d/react` prop) or the `poster-fit` attribute on `<wave-3d>` — e.g. a non-wave /
  different-aspect placeholder that should crop rather than stretch can opt back into `"cover"`.

### Patch Changes

- Updated dependencies [[`6926a8b`](https://github.com/Amir-Abushanab/wave3d/commit/6926a8b81ddb8c05ccc9461cd89e2b28afaae38d), [`6926a8b`](https://github.com/Amir-Abushanab/wave3d/commit/6926a8b81ddb8c05ccc9461cd89e2b28afaae38d)]:
  - @wave3d/core@0.3.0

## 0.2.2

### Patch Changes

- Updated dependencies [[`e270931`](https://github.com/Amir-Abushanab/wave3d/commit/e270931a31d485d8cbf7adcb1bbc849d33b0e731)]:
  - @wave3d/core@0.2.2

## 0.2.1

### Patch Changes

- [`0efadf6`](https://github.com/Amir-Abushanab/wave3d/commit/0efadf62fea3f3713ec917af2506cb13a1206266) Thanks [@Amir-Abushanab](https://github.com/Amir-Abushanab)! - Rewrite the README and package description for clarity: a quick studio-to-site walkthrough, scannable exports, and tidied prose. No API changes.

- Updated dependencies [[`0efadf6`](https://github.com/Amir-Abushanab/wave3d/commit/0efadf62fea3f3713ec917af2506cb13a1206266)]:
  - @wave3d/core@0.2.1

## 0.2.0

### Minor Changes

- Add `handle.snapshot()` (with `SnapshotOptions`) to capture the running wave as an image, plus an optional fixed-frame `time` on `captureImage` / `snapshot` for reproducible posters.

- Bundle `@wave3d/core` as a dependency (previously a peer) and declare `three` as an explicit peer, so consumers install just the wrapper plus three (e.g. `pnpm add @wave3d/react three`).

### Patch Changes

- Updated dependencies []:
  - @wave3d/core@0.2.0
