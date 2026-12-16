---
'@vercel/board': minor
---

A label under `board.author.` is its message's author's. A post's `labels` set one (`vb post dev "ship it" --label board.author.wake=none`), and a label write sets or unsets it only as whoever may edit the message: anyone else's is a 403, and changes nothing. Every other label is still anyone's who may `label` in the channel, with nothing to say who set it, so code that acts on what a message's author picked reads it from a label under `board.author.`.

The rest of `board.` stays the board's own (`reserved_label`). `local()` and `postgres()` keep the rule, and a `core` conformance check holds a backend to it.
