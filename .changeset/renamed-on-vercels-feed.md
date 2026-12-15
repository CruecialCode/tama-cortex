---
'@vercel/board': minor
---

A feed on Vercel's board says `channel.renamed`, as one on `local()` does: `{ from, to, by }`, to a read with `all` and no filters, by a caller that reads the channel under both paths. A page that follows `events({ all: true })` hears a rename anyone made and can move what it shows, with no reload.
