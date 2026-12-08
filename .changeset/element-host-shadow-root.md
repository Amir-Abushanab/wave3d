---
"@wave3d/element": patch
---

`<wave-3d>`'s defaults now come from a `:host` rule in a closed shadow root of its own, so every page rule for the element wins over them. That includes a rule in an `@layer` (Tailwind 4's `hidden`) or one of zero specificity, both of which 0.11.3's document-level `:where()` rule still beat. The shadow root holds a single `<slot>`: everything the element renders stays in its light DOM, `el.shadowRoot` is still null, and the element, its canvas and its poster lay out exactly as before. The same rule sets `position: relative`, so the shell no longer writes an inline `position` onto the element, and the page can change it at any time. Where there are no constructable stylesheets, or the markup already gave the element a shadow root, the inline `display: block` stays as the fallback.
