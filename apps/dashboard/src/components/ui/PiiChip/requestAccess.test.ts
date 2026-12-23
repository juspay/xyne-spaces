import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  offersRequestAccess,
  openRequestAccess,
  registerRequestAccessHost,
  requestAccessSubject,
  requestOutcomeView,
  requestReasonProblem,
} from './requestAccess';

const token = (type: string, origin: string): string =>
  `dlp1.${type}.${origin}.row_1.${'a'.repeat(22)}.${'b'.repeat(43)}`;

describe('what a request asks for', () => {
  it('names the kind of value and the place', () => {
    expect(requestAccessSubject(token('PHONE', 'message'))).toBe('Phone numbers in this thread');
    expect(requestAccessSubject(token('EMAIL', 'email_subject'))).toBe(
      'Email addresses in this thread',
    );
    expect(requestAccessSubject(token('PAN', 'ticket_title'))).toBe('PAN numbers on this ticket');
    expect(requestAccessSubject(token('UPI', 'form_value'))).toBe('UPI IDs on this ticket');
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
