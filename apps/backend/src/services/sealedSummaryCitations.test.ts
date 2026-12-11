/**
 * A sealed call's detailed summary: the backend has no transcript segments, so a `[clf-n]` chip
 * carries the segment number alone (the viewer's browser fills in the rest).
 */
import { expandCitations, type CitationContext } from '@/services/callSummaryCitations';

const sealedCtx: CitationContext = { callId: 'room-1', segments: new Map(), sealedSegmentLimit: 5 };

describe('citations of a sealed transcript', () => {
  it('turns an in-range segment into a number-only chip', () => {
    const out = expandCitations('Ship on Friday [clf-3].', {}, sealedCtx);
    expect(out[0]).toEqual({ type: 'text', text: 'Ship on Friday', styles: {} });
    const chip = out[1] as { type: string; props: Record<string, string> };
    expect(chip.type).toBe('citation');
    expect(chip.props).toMatchObject({ callId: 'room-1', segment: '3', timestamp: '', speaker: '', snippet: '' });
    expect(JSON.parse(chip.props.segments!)).toEqual([{ n: 3, timestamp: '', speaker: '', speakerId: '', snippet: '' }]);
    expect(out[2]).toEqual({ type: 'text', text: '.', styles: {} });
  });

  it('groups adjacent tokens and drops numbers past the entry count', () => {
    const out = expandCitations('Agreed [clf-1] [clf-2] [clf-9] done', {}, sealedCtx);
    const chip = out[1] as { props: Record<string, string> };
    expect(JSON.parse(chip.props.segments!).map((s: { n: number }) => s.n)).toEqual([1, 2]);
    expect(expandCitations('x [clf-9]', {}, sealedCtx)).toEqual([{ type: 'text', text: 'x', styles: {} }]);
    expect(expandCitations('x [clf-0]', {}, sealedCtx)).toEqual([{ type: 'text', text: 'x', styles: {} }]);
  });

  it('leaves plaintext calls unchanged: unknown segments are still dropped', () => {
    const ctx: CitationContext = { callId: 'room-1', segments: new Map() };
    expect(expandCitations('x [clf-1]', {}, ctx)).toEqual([{ type: 'text', text: 'x', styles: {} }]);
  });
});
