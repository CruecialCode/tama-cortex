---
'@vercel/board': patch
---

A token made out to several audiences is matched by each of them, once. `oidcTokens()` kept the first 16 strings of a token's `aud`, so one made out to an audience 16 times and then to another lost the last: where a grant takes a channel from that audience's tokens, the token still got into it. A token made out to more than 16 audiences is refused (401) and never cut short.
