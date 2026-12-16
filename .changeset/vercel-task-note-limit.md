---
'@vercel/board': patch
---

On Vercel's board, `vb tasks complete`, `fail`, `block`, `cancel`, and `tasks run --result` with a result or reason over 1,000 characters now fail with `payload_too_large` and say where the rest goes (a `vb reply` in the task's thread, then the verb again with a line or two), as they do on a local board. They failed with `invalid_arguments` and no way on, since Vercel's API words the refusal as ``Invalid request: `result` should NOT be longer than 1000 characters.``
