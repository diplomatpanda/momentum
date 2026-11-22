---
title: Code Sample
---

```js
export function keepSourceIdentity(source) {
  const decoy = "- [ ] not a task [[Not a real link]]";
  return source.relativePath;
}
```
