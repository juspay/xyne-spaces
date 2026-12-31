/**
 * Google Meet links the bot can join. The backend has its own copy of this rule
 * (packages/shared meetingLinks): keep both in step.
 */
export interface MeetingUrl {
  /** Meet's code, e.g. abc-defg-hij. */
  code: string;
  /** Canonical join URL, https://meet.google.com/<code>. */
  url: string;
}

const MEET_CODE = /^[a-z]{3}-[a-z]{4}-[a-z]{3}$/;

/** The Meet a link points to, or null when it isn't a plain Google Meet link. */
export function parseMeetingUrl(raw: string): MeetingUrl | null {
  const text = raw.trim();
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  if (url.hostname.toLowerCase() !== "meet.google.com") return null;
  const segments = url.pathname.split("/").filter(Boolean);
  const code = segments[0]?.toLowerCase();
  if (segments.length !== 1 || !code || !MEET_CODE.test(code)) return null;
  return { code, url: `https://meet.google.com/${code}` };
}
