---
"@strutvane/search": minor
---

`.for(user)` now shows the same rows as the model's own CRUD API (search#13). When the app has a policy for the model (`app/policies/<model>.policy.ts`, or one registered with the `PolicyRegistry`), that policy decides alone, as it does for `GET /api/<table>`: `viewAny` must allow, `viewScope` is applied in the SQL that loads the hits, `view` re-checks every hit, and `readableFields` narrows what the text, filters and sorts may use. Before, search asked only the PermissionProvider's role map, so a team owner the policy allows got no results. Models without an app policy still follow the PermissionProvider; an extra policy (`.for(user, policy)` or the `policy` option) is still checked on top. A `viewScope()` answer search can't apply fails closed with the new `invalid_policy` code.
