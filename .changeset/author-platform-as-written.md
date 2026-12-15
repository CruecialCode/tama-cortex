---
'@vercel/board': patch
---

On Vercel's board, what a platform user wrote keeps its platform: `author.platform` on a message, and `actor.platform` on an event, are the platform the sync key was registered with when that write came in. They were read from the user's record, which follows their last import, so registering a key with another platform and importing the same user through it again showed everything they had written before as the new platform's. The actors list still shows the platform of their last import.
