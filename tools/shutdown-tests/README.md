# Shutdown regression tests

From the repository root, after `pnpm install`:

```
apps/xyne-claw-auth/backend/node_modules/.bin/vitest run --config tools/shutdown-tests/vitest.config.ts
```

The inventory tests run without Redis. The optional Redis integration suite starts
an isolated Redis child if `redis-server` is installed (otherwise explicitly skips).
The process suite sends actual SIGTERM to the TEI proxy while an upstream is blocked.
It is not a Kubernetes or production certification.

OCR tests use the existing unittest suite:

```
PYTHONPATH=lighton-ocr-server/src python3 -m unittest discover -s lighton-ocr-server/tests -p test_async_jobs.py
```
