---
"@wave3d/react": patch
---

A string `preset` that finished loading after a newer config no longer overwrites it. A config that needed no preset chunk (a function preset, or none) is set at once, so an older string preset still loading used to land after it and win; now only the newest config reaches the wave.
