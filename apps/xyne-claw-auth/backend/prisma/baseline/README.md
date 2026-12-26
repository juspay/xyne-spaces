# Baseline for empty databases

The migrations in `../migrations` cannot be replayed on an empty database: some assume data
and backfill scripts from earlier environments. An empty database is instead created from this
baseline, and every migration listed in `migrations.txt` is recorded as already applied.
Migrations added after the baseline are applied on top with `prisma migrate deploy` as usual.
Existing databases never use the baseline.

| File | What it is |
|---|---|
| `schema.sql` | the full schema, generated from `../schema.prisma` |
| `extras.sql` | what the schema cannot express: CHECK constraints. Keep it idempotent |
| `migrations.txt` | the migrations the baseline already contains |

The `xyne-claw-auth` Helm chart applies it in its migration Job (`migrations` in its values),
applies the newer migrations, then runs `prisma/seed.ts`.

## Refreshing it

Refreshing is optional: newer migrations apply on top of an older baseline. Refresh it when a
migration adds something `schema.prisma` cannot express, and add that to `extras.sql`.

```bash
cd apps/xyne-claw-auth/backend
pnpm exec prisma migrate diff --from-empty --to-schema-datamodel prisma/schema.prisma --script > prisma/baseline/schema.sql
ls prisma/migrations | grep -v '^migration_lock.toml$' > prisma/baseline/migrations.txt
```

Check it against an empty Postgres before committing: apply `schema.sql` and `extras.sql`, record
the history, and `prisma migrate deploy` must report no pending migrations.
