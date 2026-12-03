# Transcript format fixtures

Both formatters of the call transcript read these files, so they cannot drift apart:

- the agent's (`transcription/formatter.py`), in `checks/test_transcript_storage.py` (`make agent-checks`);
- the backend's (`apps/backend/src/services/transcriptFormat.ts`), in `transcriptFormat.test.ts`.

`transcript_entries.json` is what the agent receives; `transcript_formatted.txt` is the exact
text both must produce from it. Change them together with both formatters.
