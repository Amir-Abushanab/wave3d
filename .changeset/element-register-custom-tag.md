---
"@wave3d/element": patch
---

`register("my-wave")` works. It threw `NotSupportedError`, because importing the package had already defined the same constructor as `<wave-3d>`; every other tag now gets a subclass of its own. Registering a tag again returns quietly, also when another copy of the package defined it, and a tag held by an unrelated element throws an error that says so.
