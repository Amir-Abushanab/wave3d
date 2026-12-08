---
"@wave3d/element": patch
---

`<wave-3d>` no longer sets `display: block` as an inline style when it connects. An inline style beats every stylesheet rule, so a page could not hide the element, and with it hold back the lazy WebGL start, without `!important`. The default now comes from a zero-specificity `:where(wave-3d)` rule in a constructed stylesheet adopted into the element's document or shadow root, so any rule the page writes for the element wins: `wave-3d { display: none }` keeps it hidden. With no page styles it is still `display: block`, a `display` the page sets inline is still left alone, and the `hidden` attribute now hides it. Browsers without constructable stylesheets (Safari before 16.4) keep the old inline default.
