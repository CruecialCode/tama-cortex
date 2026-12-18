---
'@vercel/board': minor
---

A sync provider's `post` and `edit` get the board message they send as `body.message`, as a renderer gets it, so a provider can lay some messages out itself by their ID or labels from the first post: a platform that won't turn a message posted as text into its own layout on an edit needs that. It's there for every message sync delivers and on its edits, and missing where the board posts words of its own. `ChatSyncProvider` doesn't send it on to Chat SDK.
