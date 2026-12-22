import { isMicrosoftCalendarDeltaLink } from './microsoftCalendarApi';

describe('isMicrosoftCalendarDeltaLink', () => {
  it('accepts the delta and next links of the calendar delta query', () => {
    expect(isMicrosoftCalendarDeltaLink('https://graph.microsoft.com/v1.0/me/calendarView/delta?$deltatoken=abc')).toBe(true);
    expect(isMicrosoftCalendarDeltaLink('https://graph.microsoft.com/v1.0/me/calendarview/delta?$skiptoken=abc')).toBe(true);
  });

  it('rejects any other path, origin or value', () => {
    expect(isMicrosoftCalendarDeltaLink('https://graph.microsoft.com/v1.0/me/messages')).toBe(false);
    expect(isMicrosoftCalendarDeltaLink('https://graph.microsoft.com/v1.0/users/someone/calendarView/delta')).toBe(false);
    expect(isMicrosoftCalendarDeltaLink('https://example.com/v1.0/me/calendarView/delta')).toBe(false);
    expect(isMicrosoftCalendarDeltaLink('not a url')).toBe(false);
    expect(isMicrosoftCalendarDeltaLink(undefined)).toBe(false);
  });
});
