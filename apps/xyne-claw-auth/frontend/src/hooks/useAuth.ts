import { useState, useEffect, useCallback } from "react";
import { getClawIdentity, getMe, getLoginUrl, upsertUser } from "../lib/api";
import { frontendConfig } from "../lib/config";
import { forgetDevice } from "../lib/device";
import { setCurrentUserIds, setPasskeyAccount } from "../lib/identity";
import { endSession, finishSignIn, takeSignInReturn } from "../lib/signIn";
import type { User } from "../lib/types";
import { forgetCustomTitles } from "../v3/hooks/useConversationMeta";

type AuthState =
  | { status: "loading" }
  | { status: "authenticated"; user: User }
  | { status: "unauthenticated" };

/** The desktop app signs in on the Spaces page only. */
const SIGNS_IN_ON_SPACES = "electronAPI" in window;
const AUTH_BASE_URL = `${frontendConfig.spacesAuthBaseUrl}/api/auth`;

/** Read before the router reads the address. How a login that came back to this page ended. */
let signInReturn = takeSignInReturn();
/** Why the last login didn't end in a session, for the sign-in page. */
let loginError = signInReturn && "error" in signInReturn ? signInReturn.error : null;

/** One validate/identity round per page load, shared by every `useAuth()` instance; dropped on failure. */
type ResolvedAuth = { status: "authenticated"; user: User } | { status: "unauthenticated" };

let sharedAuth: Promise<ResolvedAuth> | null = null;
let settledAuth: ResolvedAuth | null = null;

function resolveAuth(): Promise<ResolvedAuth> {
  if (sharedAuth) return sharedAuth;
  const attempt: Promise<ResolvedAuth> = (async () => {
    try {
      // The login left no session yet: finishing it in a workspace makes one.
      const back = signInReturn;
      signInReturn = null;
      if (back && "workspaceId" in back) {
        await finishSignIn(AUTH_BASE_URL, back.workspaceId).catch(() => {
          loginError = "Your workspace couldn't be opened. Sign in again.";
        });
      }
      const user = await getMe();
      await upsertUser(user).catch(() => {});
      // Both id forms of "me" (canonical Claw id + raw Spaces id) — Claw-owned
      // rows may store either, so ownership comparisons check the whole set.
      const identity = await getClawIdentity();
      setCurrentUserIds([user.id, identity?.userId, identity?.spacesUserId]);
      setPasskeyAccount(user);
      return { status: "authenticated", user } as const;
    } catch {
      setCurrentUserIds([]);
      setPasskeyAccount(undefined);
      return { status: "unauthenticated" } as const;
    }
  })();
  sharedAuth = attempt;
  void attempt.then((result) => {
    if (sharedAuth !== attempt) return;
    if (result.status === "authenticated") {
      settledAuth = result;
    } else {
      sharedAuth = null;
      settledAuth = null;
    }
  });
  return attempt;
}

export function useAuth() {
  const [state, setState] = useState<AuthState>(() => settledAuth ?? { status: "loading" });

  useEffect(() => {
    let active = true;
    void resolveAuth().then((result) => {
      if (active) setState(result);
    });
    return () => {
      active = false;
    };
  }, []);

  const login = useCallback(() => {
    window.location.href = SIGNS_IN_ON_SPACES ? "/" : getLoginUrl();
  }, []);

  /** Ends the Spaces session Claw shares; the person stays signed in here when that fails. */
  const logout = useCallback(async () => {
    if (!(await endSession(AUTH_BASE_URL, !SIGNS_IN_ON_SPACES))) {
      window.alert(SIGNS_IN_ON_SPACES ? "Couldn't log out here. Log out in Spaces instead." : "Couldn't log out. Check your connection and try again.");
      return;
    }
    if (settledAuth?.status === "authenticated") forgetCustomTitles(settledAuth.user.id);
    // Whoever uses this browser next can't sign with the person's key.
    await forgetDevice().catch(() => {});
    if (SIGNS_IN_ON_SPACES) window.location.assign("/");
    else window.location.reload();
  }, []);

  return { ...state, loginError, login, logout };
}
