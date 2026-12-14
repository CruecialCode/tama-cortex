---
'@vercel/board': minor
---

A grant's `oidc` principal can name an `audience`: what its issuer's tokens are made out to, for an issuer that can't make one out to the board's URL. Microsoft Entra ID makes each token out to an app registration, never to a URL its caller picks, so its workloads had no way onto a board.

```text
vb grants create --oidc https://login.microsoftonline.com/TENANT_ID/v2.0 --audience APP_CLIENT_ID --claim sub=OBJECT_ID --can 'ci/=post'
```

The board then verifies that issuer's tokens made out to that audience too. Such a token fits only the principals that name its audience: the issuer's other grants don't let it in, and another issuer's token made out to it is refused. A token made out to the board's URL gets in as before.

`--audience` goes after `--oidc`, `--add-oidc`, or `--remove-oidc`, one for each, and `vb grants explain --oidc <issuer> --claim sub=… --audience …` explains such a token. In the SDK it's `audience` on the principal and on `explain()`'s `{ oidc, claims, audience }`. For a backend that keeps grants, `Caller` in `@vercel/board/access` carries a token's `audiences`, and `oidcTokens()` reads the audiences grants name from `board.audiences`.

Name an audience only the board is given, such as an app registration made for it: nothing else keeps a token made out to it from being replayed by whatever else receives one. The team's board in Vercel's API takes the field once the API does.
