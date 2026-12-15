---
"@vercel/board": patch
---

Add an opt-in `markdown` display mode (inside a column-aligned hairline box shared with `text` and `escaped`) for multi-line Markdown strings in schema blocks, move overflowing-token expand/collapse off the tree chevron gutter onto a stationary inline `↗` / `↙` toggle, and tighten nested block indentation using `ch` units with collapsed gutters on leaf-only collections.
