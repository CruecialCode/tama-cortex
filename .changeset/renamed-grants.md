---
'@vercel/board': minor
---

`renamedGrants({ grants, from, to, under })`, from `@vercel/board/access`, works out what a channel's rename has to do to a board's grants so the channel keeps its access: a private channel stays private, and whoever a folder let in or shut out stays so. Grants name paths, so the lines that decided the channel are written at its new path, in the same grants: its own lines go with it, and the lines of the nearest folder it leaves are copied onto it. It answers each changed grant's `can` (`then`), the lines to write before the rename where the two can't be written at once (`first`), and where a line changes (`patterns`), or `{ refused }` with the reason and the grants in the way when the channel couldn't keep what it had. It does no I/O: a backend that keeps grants and renames channels runs it.
