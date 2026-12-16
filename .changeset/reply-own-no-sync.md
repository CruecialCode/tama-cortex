---
"@vercel/board": patch
---

The conformance kit checks that a reply's `noSync` reads back as its author sent it: a reply posted without it in a thread kept on the board reads `false`, and still reaches no platform.
