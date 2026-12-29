/** Where this tab started a sign-in, kept in the tab until the login comes back to it. */
const STARTED_KEY = "xyne.claw.signIn";
/** As long as the backend keeps a login waiting for its workspace. */
const STARTED_MAX_AGE_MS = 10 * 60_000;
/** This browser's device key, shared with the Spaces dashboard on the same origin (its getWebDeviceKey). */
const DEVICE_KEY = "xd";

type Started = { at: number; pathname: string; search: string; hash: string };

function started(): Started | null {
  try {
    const s = JSON.parse(window.sessionStorage.getItem(STARTED_KEY) ?? "null") as Started | null;
    return s && s.pathname === window.location.pathname && Date.now() - s.at < STARTED_MAX_AGE_MS ? s : null;
  } catch {
    return null;
  }
}

/** Whether this tab can keep where a login started. */
function hasTabStorage(): boolean {
  try {
    window.sessionStorage.getItem(STARTED_KEY);
    return true;
  } catch {
    return false;
  }
}

/**
 * Note that this tab signs in from here, and answer the address the login comes back to: the page
 * without its query and fragment, which stay in this tab (takeSignInReturn puts them back).
 */
export function startSignIn(): string {
  const { origin, pathname, search, hash } = window.location;
  try {
    window.sessionStorage.setItem(STARTED_KEY, JSON.stringify({ at: Date.now(), pathname, search, hash } satisfies Started));
  } catch {
    // No tab storage: the login comes back to the bare page.
  }
  return `${origin}${pathname}`;
}

/** The workspace the login offers: the only one, or the first of several (choosing is the dashboard's). */
function offeredWorkspace(params: URLSearchParams): string | null {
  try {
    const first = (JSON.parse(params.get("workspaces") ?? "[]") as Array<{ id?: unknown; workspaceId?: unknown }>)[0];
    const id = first?.id ?? first?.workspaceId;
    if (typeof id === "string" && id) return id;
  } catch {
    // Not a list: no workspace from it.
  }
  return params.get("autoLoginWorkspace") || null;
}

/** Shown when a login came back but this tab can't finish it: no tab storage, too long ago, or no workspace. */
const NOT_FINISHED = "The sign-in couldn't be finished here. Try again, or sign in on Xyne Spaces and open this page again.";

/**
 * The end of a login: takes its answer out of the address, puts the page's own query and fragment
 * back, and says which workspace to finish in, or why there is none. Null when no login came back.
 * Call it once, before anything reads the address.
 */
export function takeSignInReturn(): { workspaceId: string } | { error: string } | null {
  const params = new URLSearchParams(window.location.search);
  const succeeded = params.get("success") === "true";
  const from = started();
  // A refused login names its error and a message; without tab storage nothing else tells it came back.
  const refused = params.has("error") && (from !== null || (params.has("message") && !hasTabStorage()));
  if (!succeeded && !refused) return null;
  try {
    window.sessionStorage.removeItem(STARTED_KEY);
  } catch {
    // Nothing kept.
  }
  window.history.replaceState(null, "", `${window.location.pathname}${from?.search ?? ""}${from?.hash ?? ""}`);
  if (!succeeded) return { error: params.get("message") || "The sign-in was refused." };
  const workspaceId = from && offeredWorkspace(params);
  return workspaceId ? { workspaceId } : { error: NOT_FINISHED };
}

/** This browser's device key, made when missing. The desktop app sends its own in its place. */
function deviceKey(): string {
  try {
    const known = window.localStorage.getItem(DEVICE_KEY);
    if (known) return known;
    const made = crypto.randomUUID();
    window.localStorage.setItem(DEVICE_KEY, made);
    return made;
  } catch {
    return crypto.randomUUID();
  }
}

const headers = () => ({ Accept: "application/json", "Content-Type": "application/json", "x-device-id": deviceKey() });

/** Finish the login in `workspaceId`, for the session cookie of that workspace. Throws when the server refuses. */
export async function finishSignIn(authUrl: string, workspaceId: string): Promise<void> {
  const res = await fetch(`${authUrl}/login-workspace`, { method: "POST", credentials: "include", headers: headers(), body: JSON.stringify({ workspaceId }) });
  if (!res.ok) throw new Error(`login-workspace: HTTP ${res.status}`);
}

/**
 * End this browser's Spaces session, which Claw shares; what the person approved on other devices or for
 * scheduled jobs and connections stays (the logout body's `signOut` would end it). True once it is over, also when it already was;
 * with `ownCookie` false (the desktop app's panel) a missing login cookie doesn't say that it is.
 */
export async function endSession(authUrl: string, ownCookie = true): Promise<boolean> {
  const logout = () => fetch(`${authUrl}/logout`, { method: "POST", credentials: "include", headers: headers(), body: "{}" });
  try {
    const first = await logout();
    if (first.status !== 401) return first.ok;
    // The short-lived token ran out while the session may still be there: renew it, then end the session.
    const renewed = await fetch(`${authUrl}/refresh-session`, { credentials: "include", headers: headers() });
    // 401: no session. 403: the account may no longer use it, and the server ended it.
    if (!renewed.ok) return (renewed.status === 401 && ownCookie) || renewed.status === 403;
    return (await logout()).ok;
  } catch {
    return false;
  }
}
