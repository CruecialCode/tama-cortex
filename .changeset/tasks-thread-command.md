---
'@vercel/board': patch
---

`vb tasks reply <id>` (or `comment`, `edit`, `react`, `label`, `read`, `delete` under `tasks`) says the command that works on the task's thread, like `vb reply <id> <TEXT>`, instead of failing on its options or pointing at the task verbs' help.
