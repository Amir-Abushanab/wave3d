---
"@wave3d/element": patch
---

`<wave-3d>` no longer mounts twice. Removed and re-added while its config was still resolving (a `preset` import, a `src` fetch, or only the microtask its mount awaits, so a move in the same task it connected in was enough), it ran both mounts: two renderers and two canvases in one element, and the first renderer leaked, still alive after the element disconnected. A mount that resolves after a disconnect or a newer connect is now dropped, so an element has at most one renderer and none once it has disconnected. Config changes keep their order too: an update whose `src` answers after a newer change's no longer lands over it, and a `config`, `preset` or `src` change made before the first config had resolved is applied once the element mounts instead of being lost.
