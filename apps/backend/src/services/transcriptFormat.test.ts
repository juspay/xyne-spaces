import { readFileSync } from 'fs';
import { join } from 'path';
import { formatTranscriptEntries, transcriptObjectPath, type TranscriptEntry } from './transcriptFormat';

// The agent's checks (python-agent/checks/test_transcript_storage.py, `make agent-checks`) run the same
// fixtures, so this test needs the python-agent directory checked out beside src/.
const FIXTURES = join(__dirname, '../../python-agent/checks/fixtures');

describe('transcript format shared with the agent', () => {
  it("formats the fixture exactly as the agent's formatter does", () => {
    const entries = JSON.parse(readFileSync(join(FIXTURES, 'transcript_entries.json'), 'utf-8')) as TranscriptEntry[];
    expect(formatTranscriptEntries(entries)).toBe(readFileSync(join(FIXTURES, 'transcript_formatted.txt'), 'utf-8'));
  });

  it("names the agent's object the way the agent does", () => {
    expect(transcriptObjectPath('room-1')).toBe('transcriptions/room-1.txt');
    expect(transcriptObjectPath('a b/c:d', true)).toBe('transcriptions/a_b_c_d_identified.txt');
  });
});
