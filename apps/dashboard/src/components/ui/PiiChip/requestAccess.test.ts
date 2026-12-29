import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  canCancelRequest,
  keepsRequestFormOpen,
  offersRequestAccess,
  openRequestAccess,
  registerRequestAccessHost,
  requestAccessSubject,
  requestOutcomeView,
  requestReasonProblem,
  sitsInsideButton,
} from './requestAccess';

const token = (type: string, origin: string): string =>
  `dlp1.${type}.${origin}.row_1.${'a'.repeat(22)}.${'b'.repeat(43)}`;

describe('what a request asks for (C6)', () => {
  const phone = token('PHONE', 'ticket_title');
  it('names the real place the backend gave, never "on this ticket"', () => {
    expect(requestAccessSubject(phone, { type: 'CONVERSATION', id: 'c1' })).toBe(
      'Phone numbers in this thread',
    );
    expect(requestAccessSubject(phone, { type: 'CHANNEL', id: 'ch1' }, 'support')).toBe(
      'Phone numbers in channel support',
    );
    expect(requestAccessSubject(phone, { type: 'CHANNEL', id: 'ch1' })).toBe(
      'Phone numbers in this channel',
    );
    expect(requestAccessSubject(phone, { type: 'BOARD', id: 'b1' }, 'Delivery')).toBe(
      'Phone numbers on board Delivery',
    );
    expect(requestAccessSubject(phone, { type: 'BOARD', id: 'b1' })).toBe(
      'Phone numbers on this board',
    );
    expect(requestAccessSubject(phone, { type: 'WORKSPACE', id: 'ws' })).toBe(
      'Phone numbers in this workspace',
    );
    for (const type of ['CONVERSATION', 'CHANNEL', 'BOARD', 'WORKSPACE'] as const) {
      expect(requestAccessSubject(phone, { type, id: 'x' })).not.toMatch(/ticket/);
    }
  });
  it('names only the kind of value before the place is known', () => {
    expect(requestAccessSubject(token('EMAIL', 'email_subject'))).toBe('Email addresses');
    expect(requestAccessSubject('not a token')).toBe('This hidden value');
  });
});

describe('the reason', () => {
  it('needs 10 to 500 characters after trimming', () => {
    expect(requestReasonProblem('   short   ')).toMatch(/at least 10/);
    expect(requestReasonProblem('Handling this refund')).toBeNull();
    expect(requestReasonProblem('x'.repeat(501))).toMatch(/under 500/);
  });
});

describe('what the chip shows after a request', () => {
  it('has one line per outcome, and offers another try only after a failure', () => {
    expect(requestOutcomeView('created')).toEqual({ text: 'Requested', retry: false });
    expect(requestOutcomeView('pending')).toEqual({ text: 'Already requested', retry: false });
    expect(requestOutcomeView('not_possible')).toEqual({
      text: 'Access cannot be requested for this value',
      retry: false,
    });
    expect(requestOutcomeView('rate_limited').retry).toBe(true);
    expect(requestOutcomeView('failed').retry).toBe(true);
  });

  it('a reason with personal details keeps the form open with its message (C7)', () => {
    expect(requestOutcomeView('reason_has_pii').text).toBe(
      'Remove personal details from the reason',
    );
    expect(requestOutcomeView('unavailable').text).toMatch(/could not be checked/);
    expect(keepsRequestFormOpen('reason_has_pii')).toBe(true);
    expect(keepsRequestFormOpen('unavailable')).toBe(true);
    expect(keepsRequestFormOpen('created')).toBe(false);
    expect(keepsRequestFormOpen('failed')).toBe(false);
  });

  it('offers "Cancel request" only for a request this chip created and knows the id of', () => {
    expect(canCancelRequest({ outcome: 'created', requestId: 'r1' })).toBe(true);
    expect(canCancelRequest({ outcome: 'created' })).toBe(false);
    expect(canCancelRequest({ outcome: 'pending', requestId: 'r1' })).toBe(false);
    expect(canCancelRequest(null)).toBe(false);
  });

  it('offers "Request access" only on a refused chip where values may be shown', () => {
    expect(offersRequestAccess(true, 'denied', null)).toBe(true);
    expect(offersRequestAccess(true, 'hidden', null)).toBe(false);
    expect(offersRequestAccess(true, 'unavailable', null)).toBe(false);
    // inside PiiRevealScope allowed={false} (search results, dropdown options)
    expect(offersRequestAccess(false, 'denied', null)).toBe(false);
    expect(offersRequestAccess(true, 'denied', 'created')).toBe(false);
    expect(offersRequestAccess(true, 'denied', 'pending')).toBe(false);
    expect(offersRequestAccess(true, 'denied', 'not_possible')).toBe(false);
    expect(offersRequestAccess(true, 'denied', 'failed')).toBe(true);
  });
});

describe('opening the form from outside a chip', () => {
  afterEach(() => vi.restoreAllMocks());

  it('reaches the mounted host with a genuine token only', () => {
    const listener = vi.fn();
    expect(openRequestAccess(token('PHONE', 'email'))).toBe(false); // no host yet
    const unregister = registerRequestAccessHost(listener);
    expect(openRequestAccess('junk')).toBe(false);
    expect(openRequestAccess(token('PHONE', 'email'))).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
    unregister();
    expect(openRequestAccess(token('PHONE', 'email'))).toBe(false);
  });
});

describe('sitsInsideButton', () => {
  const inside = (found: unknown): { parentElement: { closest(selector: string): unknown } } => ({
    parentElement: {
      closest: (selector: string): unknown => (selector === 'button' ? found : null),
    },
  });

  it('is true only when an ancestor is a button', () => {
    expect(sitsInsideButton(inside({}))).toBe(true);
    expect(sitsInsideButton(inside(null))).toBe(false);
  });

  it('is false for an element not on the page yet', () => {
    expect(sitsInsideButton(null)).toBe(false);
    expect(sitsInsideButton({ parentElement: null })).toBe(false);
  });
});
