import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { LockSimpleIcon, XIcon } from "@phosphor-icons/react";
import { Button } from "./ui/Button";
import { addPasskey, approveThisBrowser, listAgents, listDevices, removePasskey, revokeDevice, type DeviceList } from "../../lib/api";
import type { AgentLight } from "../../lib/types";
import { PASSKEYS_UNSUPPORTED, passkeyFailureText } from "../../lib/chatFailure";
import { currentDevice, forgetDevice, hasPasskeys } from "../../lib/device";
import { hasAnyMarker } from "../../lib/transit";
import { useAuth } from "../../hooks/useAuth";

const date = (s: number) => new Date(s * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

/**
 * The browsers the user approved with a passkey to start runs and open history in their name
 * (lib/device.ts), and the scheduled jobs they let run without one. A job is approved where it
 * is scheduled, not here; this card only lists and revokes.
 */
export function DevicesCard({ userId }: { userId: string }) {
  const [agents, setAgents] = useState<AgentLight[]>([]);
  const [list, setList] = useState<DeviceList | null>(null);
  const [thisDevice, setThisDevice] = useState<string | undefined>();
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setList(await listDevices());
      setThisDevice((await currentDevice())?.id);
      setError(null);
    } catch {
      setError("Couldn't load your devices.");
    }
  }, []);

  useEffect(() => {
    void load();
    void listAgents(userId).then(setAgents).catch(() => setAgents([]));
  }, [load, userId]);

  const [approving, setApproving] = useState(false);
  /** A change that asks for the passkey. */
  const withPasskey = async (change: () => Promise<void>, failed: string) => {
    setApproving(true);
    try {
      await change();
      await load();
    } catch (err) {
      // A first passkey may be saved though approving this browser with it was cancelled.
      await load();
      setError(passkeyFailureText(err, failed));
    } finally {
      setApproving(false);
    }
  };
  const revoke = (target: { deviceId: string } | { delegationId: string } | { all: true }) =>
    withPasskey(async () => {
      await revokeDevice(userId, target);
      if ("all" in target || ("deviceId" in target && target.deviceId === thisDevice)) await forgetDevice();
    }, "Couldn't revoke. Try again.");
  const approve = () => withPasskey(() => approveThisBrowser(userId), "Couldn't approve this browser.");
  const thisApproved = !!list && list.devices.some((d) => d.id === thisDevice);

  return (
    <section className="rounded-xl border border-xyne-border-subtle bg-xyne-surface p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-[13px] font-semibold text-xyne-fg-primary">Devices</h2>
          <p className="mt-0.5 text-[12px] text-xyne-fg-muted">
            Browsers you approved with your passkey. Each can start runs and open your history for 30 days.
          </p>
        </div>
        <div className="flex shrink-0 gap-2">
          {list && !thisApproved && (
            <Button variant="primary" size="sm" onClick={() => void approve()} disabled={approving}>
              {approving ? "Approving…" : list.passkeys.length > 0 ? "Approve this browser" : "Register a passkey"}
            </Button>
          )}
          {list && list.passkeys.length > 0 && (
            <Button variant="secondary" size="sm" disabled={approving} onClick={() => void revoke({ all: true })}>
              Sign out everywhere
            </Button>
          )}
        </div>
      </div>
      {error && <p className="mt-2 text-[12px] text-xyne-error-fg">{error}</p>}
      {list && (
        <ul className="mt-3 divide-y divide-xyne-border-subtle">
          {list.devices.map((d) => (
            <li key={d.id} className="flex items-center justify-between gap-3 py-2">
              <div className="min-w-0">
                <p className="truncate text-[13px] text-xyne-fg-primary">
                  {d.label || "Browser"}
                  {d.id === thisDevice && <span className="ml-2 text-[11px] text-xyne-fg-muted">This browser</span>}
                </p>
                <p className="text-[11px] text-xyne-fg-muted">Approved {date(d.createdAt)} · expires {date(d.expiresAt)}</p>
              </div>
              <Button variant="ghost" size="sm" disabled={approving} onClick={() => void revoke({ deviceId: d.id })}>
                Revoke
              </Button>
            </li>
          ))}
          {list.delegations.map((d) => (
            <li key={d.id} className="flex items-center justify-between gap-3 py-2">
              <div className="min-w-0">
                <p className="truncate text-[13px] text-xyne-fg-primary">{d.label || "Scheduled job"}</p>
                <p className="text-[11px] text-xyne-fg-muted">
                  Runs on schedule for {agents.find((a) => a.id === d.agent)?.name || "an agent"} · approved {date(d.createdAt)}
                  {d.until * 1000 > Date.now() ? ` · until ${date(d.until)}` : " · ended"}
                </p>
              </div>
              <Button variant="ghost" size="sm" disabled={approving} onClick={() => void revoke({ delegationId: d.id })}>
                Revoke
              </Button>
            </li>
          ))}
          {list.devices.length + list.delegations.length === 0 && (
            <li className="py-2 text-[12px] text-xyne-fg-muted">
              No approved devices. You'll be asked for your passkey when you next send a message.
            </li>
          )}
        </ul>
      )}
      {list && list.delegations.length > 0 && (
        <p className="mt-2 text-[11px] text-xyne-fg-muted">
          Scheduled jobs run without you for 90 days from approval, until you revoke them. Renew one
          from its job with "Approve to run". Sign out everywhere revokes them too.
        </p>
      )}
      {list && list.passkeys.length > 0 && (
        <div className="mt-3 border-t border-xyne-border-subtle pt-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-[13px] font-semibold text-xyne-fg-primary">Passkeys</h3>
              <p className="mt-0.5 text-[12px] text-xyne-fg-muted">
                {list.passkeys.length > 1
                  ? "Any of these can approve a browser, job or connection. Removing one ends what it approved."
                  : "Add a backup on another device, so losing this one doesn't lock you out."}
              </p>
            </div>
            <Button variant="secondary" size="sm" disabled={approving} onClick={() => void withPasskey(() => addPasskey(userId), "Couldn't add a passkey.")}>
              Add a passkey
            </Button>
          </div>
          <ul className="mt-1 divide-y divide-xyne-border-subtle">
            {list.passkeys.map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-3 py-2">
                <div className="min-w-0">
                  <p className="truncate text-[13px] text-xyne-fg-primary">{p.name || "Passkey"}</p>
                  <p className="text-[11px] text-xyne-fg-muted">Added {date(p.createdAt)}</p>
                </div>
                {/* The last one stays: without a passkey every approval starts over by email. */}
                {list.passkeys.length > 1 && (
                  <Button variant="ghost" size="sm" disabled={approving} onClick={() => void withPasskey(() => removePasskey(userId, p.id), "Couldn't remove the passkey.")}>
                    Remove
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

/** Whether this browser holds an approved device key; undefined until read. Read again when the tab comes back. */
function useBrowserApproved(): boolean | undefined {
  const [approved, setApproved] = useState<boolean>();
  useEffect(() => {
    const read = () => void currentDevice().then((d) => setApproved(!!d));
    read();
    document.addEventListener("visibilitychange", read);
    return () => document.removeEventListener("visibilitychange", read);
  }, []);
  return approved;
}

/** Approves this browser with the user's passkey, then reloads: texts open inside each page's fetches. */
function ApproveBrowserButton() {
  const auth = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (auth.status !== "authenticated") return null;
  const approve = async () => {
    setBusy(true);
    setError(null);
    try {
      await approveThisBrowser(auth.user.id);
      location.reload();
    } catch (err) {
      setError(passkeyFailureText(err, "Couldn't approve this browser."));
      setBusy(false);
    }
  };
  return (
    <>
      <Button variant="secondary" size="sm" disabled={busy} onClick={() => void approve()}>
        {busy ? "Approving…" : "Approve this browser"}
      </Button>
      {error && <span className="text-[12px] text-xyne-error-fg">{error}</span>}
    </>
  );
}

/**
 * `children` once `value` holds no marker left unopened (lib/transit.ts); until then a sealed line in
 * their place. Inline, so it fits in a bubble or a `<pre>`.
 */
export function SealedText({ value, children, className = "" }: { value: unknown; children?: ReactNode; className?: string }) {
  return hasAnyMarker(value) ? <SealedNote className={className} /> : <>{children}</>;
}

/** The sealed line; apart from SealedText so that only a sealed value reads the device. */
function SealedNote({ className }: { className: string }) {
  const approved = useBrowserApproved();
  if (approved === undefined) return null;
  return (
    <span className={`flex flex-wrap items-center gap-2 font-sans text-[12px] text-xyne-fg-muted ${className}`}>
      <LockSimpleIcon size={13} className="shrink-0" />
      {approved ? (
        "Sealed. This browser can't open it."
      ) : !hasPasskeys() ? (
        PASSKEYS_UNSUPPORTED
      ) : (
        <>
          Sealed. Approve this browser to view.
          <ApproveBrowserButton />
          <Link to="/v3/settings" className="underline hover:text-xyne-fg-primary">
            Devices
          </Link>
        </>
      )}
    </span>
  );
}

const BANNER_DISMISSED = "claw-approve-browser-dismissed";

/** Under the shell's header while this browser isn't approved; dismissed for the browser session. */
export function ApproveBrowserBanner() {
  const approved = useBrowserApproved();
  const [dismissed, setDismissed] = useState(() => sessionStorage.getItem(BANNER_DISMISSED) === "1");
  if (approved !== false || dismissed || !hasPasskeys()) return null;
  return (
    <div data-id="approve-browser-banner" className="flex shrink-0 items-center gap-3 border-b border-xyne-border-subtle bg-xyne-surface px-[24px] py-2 text-[12px] text-xyne-fg-muted">
      <LockSimpleIcon size={14} className="shrink-0" />
      <span className="min-w-0 flex-1">This browser isn't approved for Claw, so your agents' texts and chat history stay sealed.</span>
      <ApproveBrowserButton />
      <button
        type="button"
        aria-label="Dismiss"
        onClick={() => {
          sessionStorage.setItem(BANNER_DISMISSED, "1");
          setDismissed(true);
        }}
        className="text-xyne-fg-muted hover:text-xyne-fg-primary"
      >
        <XIcon size={14} />
      </button>
    </div>
  );
}
