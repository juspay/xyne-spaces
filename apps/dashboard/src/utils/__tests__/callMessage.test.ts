import { describe, expect, it } from 'vitest';
import { callMessageTitle, sealedTranscriptCallId } from '../callMessage';

describe('sealedTranscriptCallId', () => {
  it('returns the call id of a sealed transcript or identified transcript', () => {
    expect(sealedTranscriptCallId({ type: 'transcript', sealed: true, callId: 'c1' })).toBe('c1');
    expect(
      sealedTranscriptCallId({ type: 'identified_transcript', sealed: true, callId: 'c2' }),
    ).toBe('c2');
  });

  it('is null for a plaintext transcript, another attachment, or no call id', () => {
    expect(sealedTranscriptCallId({ type: 'transcript', callId: 'c1' })).toBeNull();
    expect(sealedTranscriptCallId({ type: 'transcript', sealed: 'true', callId: 'c1' })).toBeNull();
    expect(sealedTranscriptCallId({ type: 'recording', sealed: true, callId: 'c1' })).toBeNull();
    expect(sealedTranscriptCallId({ type: 'transcript', sealed: true })).toBeNull();
    expect(sealedTranscriptCallId({ type: 'transcript', sealed: true, callId: '' })).toBeNull();
    expect(sealedTranscriptCallId(null)).toBeNull();
    expect(sealedTranscriptCallId(undefined)).toBeNull();
  });
});

describe('callMessageTitle', () => {
  const ended = 'A and B were in the call for 4m';

  it('is the content once the AI title has replaced it', () => {
    expect(callMessageTitle({ callEndedText: ended }, 'Weekly sync')).toBe('Weekly sync');
  });

  it('is null while the content is still the call-ended text (shown once, as the header)', () => {
    expect(callMessageTitle({ callEndedText: ended }, ended)).toBeNull();
  });

  it('is null without a call-ended text or content', () => {
    expect(callMessageTitle({}, 'Weekly sync')).toBeNull();
    expect(callMessageTitle({ callEndedText: '' }, 'Weekly sync')).toBeNull();
    expect(callMessageTitle(null, 'Weekly sync')).toBeNull();
    expect(callMessageTitle({ callEndedText: ended }, '')).toBeNull();
    expect(callMessageTitle({ callEndedText: ended }, null)).toBeNull();
  });
});
