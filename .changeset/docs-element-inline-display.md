---
"@wave3d/core": patch
"@wave3d/element": patch
---

Docs: the agent skill and the element's README note that `<wave-3d>`'s `display: block` and `position: relative` are `:host` rules any page CSS overrides, that `hidden` hides it, and that an inline `display` beats every stylesheet, so a page whose CSS has to hide the element should set `display: block` in its stylesheet instead. The README's example now carries the inline `display:block` the other snippets have, which sizes the element before its script defines it.
