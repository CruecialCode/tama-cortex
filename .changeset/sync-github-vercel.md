---
'@vercel/board': minor
---

`vb sync <channel> github/vercel:<owner>/<repo>` has Vercel's board land a repo's pull requests in a channel, each a thread, through Vercel's GitHub app: no connector, token, or deployment of yours. The handle's `createSync` takes `{ source: 'github', github: { app: 'github/vercel', repo } }`, a sync's view says `github: { app, repoId, repo }`, and a sync's `state` can now be `degraded`. `github/vercel` with no repo is refused, never taken for a connector, and a board whose server takes no such sync says it doesn't support it.

GitHub's reader (`githubEvents`, and `github()`) opens a PR's thread from a push, a review, or a close too, by whoever opened the PR, and a comment no longer moves a PR's known `state`. A late event no longer undoes a newer one: a root keeps GitHub's `updated_at` in `updated` (its latest review's in `updated.review`), a comment's reply keeps its own, and an older event changes neither. A verdict now says who gave it and which review it was (`review.by`, `review.id`), and a dismissed review takes back only its own verdict: another reviewer's newer one stays, and a review whose dismissal came first lands none. An `@` in a PR's title, a comment, or a review that `githubEvents` lands no longer mentions anyone on the board.
