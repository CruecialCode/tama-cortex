---
'@vercel/board': patch
---

`tasks create --help` gives the example of a plan task's `needs` before what a `needs` holds, so `--file`'s description no longer ends with a list in brackets. The Vercel CLI, which runs board's commands, reads a description that ends that way as a default written the old way (`[3m]`), and its checks refuse it: it couldn't take 0.86.1 or 0.87.0.
