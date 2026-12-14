---
'@vercel/board': patch
---

A sync names everyone a message names, however many actors the board has: who wrote it, and who its text mentions. On a board with more than 100 actors, one past the first 100 by handle reached Slack as their ID (`@[vercel:user:…+zed]`), and so did a profile under another (`julian/claude/812`) on any board, since the sync read one page of the actors list.
