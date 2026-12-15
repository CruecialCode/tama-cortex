---
'@vercel/board': minor
---

A task that's for anyone says who made it so. `assignedBy` is now who set `for` to what it is, `null` included: the task's maker when it's made for anyone, and whoever returned it to the pool with `tasks.assign(id, null)` or `vb tasks assign <id> --pool`. It was `null` while a task was for anyone, so a pick someone else took off read the same as a task its owner left open.

`assignedBy` is `null` only where nothing says who: a task whose `for` was set before the board kept it, one made for anyone or returned to the pool before this release included. Code that took `assignedBy !== null` to mean "assigned" reads `for` instead. `needsBy` is unchanged. The `tasks` conformance check holds a backend to it.
