import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "./ui/Button";
import { PageHeader } from "./ui/PageHeader";
import { PageLayout } from "./ui/PageLayout";
import { accessRequests, allowedLlmProviders, changeAgentGrants, changeLlmEndpoint, EVERY_AGENT, llmEndpoints, type AccessRequest, type AccessRequests, type SharedLogin } from "../../lib/api";

/** The data plane's refusals, in words; a cancelled prompt says nothing. */
const REFUSAL: Record<string, string> = {
  "not-an-org-admin": "Only an org admin can grant access.",
  "passkeys-unsupported": "This browser can't use passkeys.",
};

/**
 * For an org admin: the org's shared logins (granted once for every agent, or to chosen ones),
 * agents that use someone else's connection (an agent they call, a subagent's) not yet granted, and
 * custom LLM endpoints saved in the org. Granting or approving
 * signs exactly these with the admin's passkey; the data plane checks it, and until then those
 * tool calls and model calls are refused.
 */
export function AccessRequestsPage({ userId }: { userId: string }) {
  const [data, setData] = useState<AccessRequests | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [endpoints, setEndpoints] = useState<{ pending: string[]; approved: string[] }>({ pending: [], approved: [] });

  const [providers, setProviders] = useState<string[] | null>(null);

  const load = useCallback(async () => {
    try {
      const d = await accessRequests(userId);
      setData(d);
      setProviders(d.orgAdmin ? await allowedLlmProviders(userId) : null);
      setEndpoints(d.orgAdmin ? await llmEndpoints(userId) : { pending: [], approved: [] });
      setError(null);
    } catch {
      setError("Couldn't load access requests.");
    }
  }, [userId]);

  useEffect(() => {
    void load();
  }, [load]);

  const whose = (c: string) => {
    if (c === "global") return "the org's";
    if (c.startsWith("subagent:")) return "a subagent's";
    const id = c.slice("agent:".length);
    return `${data?.names[id] ?? id}'s`;
  };

  const grant = async (r: AccessRequest) => {
    if (!data?.orgId) return;
    setBusy(r.agentId);
    try {
      await changeAgentGrants(userId, data.orgId, "add", r.agentId, r.grants);
      await load();
    } catch (err) {
      const reason = (err as { reason?: string }).reason ?? "";
      if (reason !== "passkey-cancelled") setError(REFUSAL[reason] ?? "Couldn't grant access. Try again.");
    } finally {
      setBusy(null);
    }
  };

  // A shared login, for every agent or one.
  const share = async (server: string, change: "add" | "remove", agent: string) => {
    if (!data?.orgId) return;
    setBusy(`${server} ${agent}`);
    try {
      await changeAgentGrants(userId, data.orgId, change, agent, [{ server, credential: "global" }]);
      await load();
    } catch (err) {
      const reason = (err as { reason?: string }).reason ?? "";
      if (reason !== "passkey-cancelled") setError(REFUSAL[reason] ?? "Couldn't change who uses this login. Try again.");
    } finally {
      setBusy(null);
    }
  };

  // Approve or remove at the data plane with the admin's passkey.
  const review = async (origin: string, approve: boolean) => {
    if (!data?.orgId) return;
    setBusy(origin);
    try {
      await changeLlmEndpoint(userId, data.orgId, origin, approve);
      await load();
    } catch (err) {
      const reason = (err as { reason?: string }).reason ?? "";
      if (reason !== "passkey-cancelled") setError(REFUSAL[reason] ?? "Couldn't change the endpoint. Try again.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <PageLayout
      header={<PageHeader title="Access requests" description="Your org's shared logins, agents asking to use connections that aren't their own, and custom LLM endpoints" />}
      body={
        <div className="mx-auto w-full max-w-[860px] space-y-3 px-[20px]">
          {error && <p className="rounded-lg border border-xyne-error-border bg-xyne-error-bg px-4 py-3 text-[13px] text-xyne-error-fg">{error}</p>}
          {data && !data.orgAdmin && <p className="py-6 text-[13px] text-xyne-fg-muted">Only your org's admins grant access to others' connections.</p>}
          {data?.orgAdmin && data.requests.length === 0 && data.shared.length === 0 && endpoints.pending.length === 0 && endpoints.approved.length === 0 && <p className="py-6 text-[13px] text-xyne-fg-muted">Nothing is waiting for an admin.</p>}
          {providers && (
            <section className="rounded-xl border border-xyne-border-subtle bg-xyne-surface p-3">
              <h2 className="text-[13px] font-semibold text-xyne-fg-primary">AI providers</h2>
              <p className="mt-0.5 text-[12px] text-xyne-fg-muted">
                {providers.length > 0
                  ? `This deployment allows only: ${providers.join(", ")}.`
                  : "Every provider is allowed: this deployment has no list of allowed providers. Whoever runs it can set one (CLAW_ALLOWED_LLM_PROVIDERS)."}
              </p>
            </section>
          )}
          {data?.shared.map((s) => (
            <SharedLoginCard key={s.server} login={s} names={data.names} busy={busy} onChange={(change, agent) => void share(s.server, change, agent)} />
          ))}
          {data?.requests.map((r) => (
            <section key={r.agentId} className="rounded-xl border border-xyne-border-subtle bg-xyne-surface p-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="text-[13px] font-semibold text-xyne-fg-primary">
                    <Link to={`/v3/agents/${encodeURIComponent(r.slug)}`} className="hover:underline">
                      {r.name}
                    </Link>
                  </h2>
                  <p className="mt-0.5 text-[12px] text-xyne-fg-muted">Asks to use, in its runs:</p>
                  <ul className="mt-1 text-[12px] text-xyne-fg-muted">
                    {r.grants.map((g) => (
                      <li key={`${g.server} ${g.credential}`}>
                        <span className="text-xyne-fg-primary">{g.server}</span> with {whose(g.credential)} connection
                      </li>
                    ))}
                  </ul>
                </div>
                <Button variant="primary" size="sm" onClick={() => void grant(r)} disabled={busy !== null} aria-busy={busy === r.agentId}>
                  {busy === r.agentId ? "Granting…" : "Grant with passkey"}
                </Button>
              </div>
            </section>
          ))}
          {endpoints.pending.map((origin) => (
            <section key={origin} className="rounded-xl border border-xyne-border-subtle bg-xyne-surface p-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="break-all text-[13px] font-semibold text-xyne-fg-primary">{origin}</h2>
                  <p className="mt-0.5 text-[12px] text-xyne-fg-muted">A custom LLM endpoint saved in your org. Approving sends its users' keys and their runs' conversations there.</p>
                </div>
                <Button variant="primary" size="sm" onClick={() => void review(origin, true)} disabled={busy !== null} aria-busy={busy === origin}>
                  {busy === origin ? "Approving…" : "Approve with passkey"}
                </Button>
              </div>
            </section>
          ))}
          {endpoints.approved.map((origin) => (
            <section key={origin} className="rounded-xl border border-xyne-border-subtle bg-xyne-surface p-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="break-all text-[13px] font-semibold text-xyne-fg-primary">{origin}</h2>
                  <p className="mt-0.5 text-[12px] text-xyne-fg-muted">An approved LLM endpoint: keys and conversations are sent here until you remove it.</p>
                </div>
                <Button variant="secondary" size="sm" onClick={() => void review(origin, false)} disabled={busy !== null} aria-busy={busy === origin}>
                  {busy === origin ? "Removing…" : "Remove with passkey"}
                </Button>
              </div>
            </section>
          ))}
        </div>
      }
    />
  );
}

/** One of the org's shared logins: who may use it, and the admin's changes to that. */
function SharedLoginCard({ login, names, busy, onChange }: { login: SharedLogin; names: Record<string, string>; busy: string | null; onChange: (change: "add" | "remove", agent: string) => void }) {
  const [agent, setAgent] = useState("");
  const { server, saved, everyAgent, agents } = login;
  const others = Object.entries(names)
    .filter(([id]) => !agents.includes(id))
    .sort((a, b) => a[1].localeCompare(b[1]));
  const button = (change: "add" | "remove", who: string, label: string, primary = false) => (
    <Button variant={primary ? "primary" : "secondary"} size="sm" onClick={() => onChange(change, who)} disabled={busy !== null || !who} aria-busy={busy === `${server} ${who}`}>
      {busy === `${server} ${who}` ? "Saving…" : label}
    </Button>
  );
  return (
    <section className="rounded-xl border border-xyne-border-subtle bg-xyne-surface p-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="break-all text-[13px] font-semibold text-xyne-fg-primary">{server}: shared login</h2>
          <p className="mt-0.5 text-[12px] text-xyne-fg-muted">
            {!saved && "This login was deleted, but it is still allowed: the next one saved would be used at once. "}
            {everyAgent ? "Every agent in your org can use it" : agents.length > 0 ? "Only the agents below can use it" : "No agent can use it yet"}
            {everyAgent ? ", including ones people make themselves, now and later." : saved ? ". Allowing every agent includes ones people make themselves, now and later." : "."}
          </p>
        </div>
        {everyAgent ? button("remove", EVERY_AGENT, "Stop with passkey") : saved && button("add", EVERY_AGENT, "Allow every agent", true)}
      </div>
      {agents.length > 0 && (
        <ul className="mt-2 space-y-1 text-[12px] text-xyne-fg-primary">
          {everyAgent && <li className="text-xyne-fg-muted">These keep it if you stop allowing every agent:</li>}
          {agents.map((id) => (
            <li key={id} className="flex items-center justify-between gap-3">
              <span className="min-w-0 truncate" title={names[id] ?? id}>{names[id] ?? id}</span>
              {button("remove", id, "Remove")}
            </li>
          ))}
        </ul>
      )}
      {!everyAgent && saved && others.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <select
            value={agent}
            onChange={(e) => setAgent(e.target.value)}
            aria-label={`Agent to allow for ${server}`}
            className="min-w-0 flex-1 rounded-lg border border-xyne-border-subtle bg-xyne-surface px-2 py-1 text-[12px] text-xyne-fg-primary"
          >
            <option value="">Or choose one agent…</option>
            {others.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
          {button("add", others.some(([id]) => id === agent) ? agent : "", "Allow this agent")}
          <p className="w-full text-[12px] text-xyne-fg-muted">If one agent calls another, allow both.</p>
        </div>
      )}
    </section>
  );
}
