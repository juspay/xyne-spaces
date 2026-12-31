# Bitbucket Integration

Git integration through webhooks: pull requests are tracked against their tickets. Xyne does not call Bitbucket's API with an account of its own.

**Location:** `src/services/bitbucketWebhookService.ts`

---

## Services

| Service | Purpose |
|---------|---------|
| `bitbucketWebhookService.ts` | Process Bitbucket webhooks |

---

## Configuration

| Variable | Purpose |
|----------|---------|
| `BITBUCKET_BASE_URL` | Bitbucket server URL |

---

## Webhook Validation

- Middleware: `bitbucketWebhookMiddleware.verify`
- Validates webhook signatures for authenticity
- Applied in `app.ts` for Bitbucket webhook routes

---

## PR Status Mapping

| Bitbucket State | Mapped Status |
|-----------------|---------------|
| `OPEN` (no comments) | `Pending` |
| `OPEN` (with comments) | `Commented` |
| `MERGED` | `Merged` |
| `DECLINED` | `Rejected` |

---

## File Locations

| File | Purpose |
|------|---------|
| `src/services/bitbucketWebhookService.ts` | Webhook processing |
| `src/auth/core/external/ciWebhookValidators.ts` | Webhook signature validation |
| `src/types/bitbucket.ts` | Type definitions |
