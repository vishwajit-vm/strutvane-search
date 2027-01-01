---
"@strutvane/search": patch
---

A search on a tenant model with no active tenant now answers a 4xx instead of a 500 (search#27). A signed-in actor outside any team, or trusted code without `runWithTenant`, gets 403 `tenant_required` (with the framework's "Workspace required" title), the status the framework uses for a team table; `.for(null)`, where nobody is signed in to pick a tenant, gets 401 `unauthenticated`. Before, both were a 500 and were logged as server errors, so a client or a monitor counting 5xx couldn't tell this from a real fault. The search still fails closed: nothing reaches the engine without a tenant. `SearchError('tenant_required').status` is now 403.
