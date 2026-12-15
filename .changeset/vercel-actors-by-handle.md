---
'@vercel/board': minor
---

On Vercel's board, finding an actor by handle no longer reads the board's whole list of actors. `actors({ prefix })` and `vb actors <prefix>` read a page of the API's own, one request for up to 100 actors however many the board has, and a write that types `@ada` asks for that handle alone, in one request.

`actors({ bare: ['claude'] })` and `GET /actors?bare=` answer whoever has that name after their owner's `/`, as `claude` is in `julian/claude`: who a bare `@claude` could mean. A write's answer still names them as its candidates. A board from before this, over `http()`, gets 400 for `bare`.
