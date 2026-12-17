# Outbound credential access rules

Who may use an outbound credential, decided by the backend. All of it lives in this folder, so it
can carry its own code owners and lint rules.

The encryption service owns each credential (URL and login). Each credential stores which rule
decides who may use it (`accessRule`, e.g. `DESK_MAILBOX`) and what that rule checks against
(`accessRef`, e.g. the desk's external-source id). They are set when the credential is created and
are never taken from a caller. Before it opens a login, the encryption service sends them, with
the request and the `resource` it is made for, to `POST /internal/outbound/verify`
(`api/internal/outboundVerify.controller.ts`), which calls `decideOutboundAccess`.

| File | What |
|---|---|
| `types.ts` | The question a rule gets, the rule type, the decision |
| `decide.ts` | Runs the rule for `accessRule`; an unknown rule, an answer other than `true`, or any error is a refusal |
| `rules/index.ts` | The rules, by `accessRule` |
| `rules/<rule>.ts` | One file per rule |

## Writing a rule

A rule is `(accessRef, question) => Promise<boolean>` and must:

1. Decide from the backend's own data: look the resource up by `question.resource.id`, never
   trust the caller's description of it.
2. Check the resource against `accessRef` by exact ids (e.g. the resource is external source
   `accessRef`), and that it is in `question.workspaceId`.
3. Check the resource's state (active, running, not deleted).
4. Return `true` only when all of that is proven. Anything else, including a missing row, is `false`.

Then list it in `rules/index.ts`, and create the feature's credentials with that `accessRule`.
