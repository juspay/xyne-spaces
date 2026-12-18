import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "./ui/Button";
import { PageHeader } from "./ui/PageHeader";
import { PageLayout } from "./ui/PageLayout";
import { accessRequests, answerLlmEndpointRequest, ApiError, changeAgentGrants, llmEndpoints, reviewLlmEndpoint, type AccessRequest, type AccessRequests, type LlmEndpointRequest } from "../../lib/api";

/** The data plane's refusals, in words; a cancelled prompt says nothing. */
const REFUSAL: Record<string, string> = {
  "not-an-org-admin": "Only an org admin can grant access.",
  "passkeys-unsupported": "This browser can't use passkeys.",
};

/**
 * For an org admin: agents that use someone else's connection (an agent they call, a subagent's,
 * the org's) not yet granted, and custom LLM endpoints saved in the org. Granting or approving
 * signs exactly these with the admin's passkey; the data plane checks it, and until then those
 * tool calls and model calls are refused.
 */
export function AccessRequestsPage({ userId }: { userId: string }) {
  const [data, setData] = useState<AccessRequests | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [endpoints, setEndpoints] = useState<{ requests: LlmEndpointRequest[]; approved: string[] }>({ requests: [], approved: [] });

  const load = useCallback(async () => {
    try {
      const d = await accessRequests(userId);
      setData(d);
      setEndpoints(d.orgAdmin ? await llmEndpoints(userId) : { requests: [], approved: [] });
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

  const pending = endpoints.requests.filter((r) => r.status === "pending" && !endpoints.approved.includes(r.origin));
  const rowOf = (origin: string) => endpoints.requests.find((r) => r.origin === origin);

  // Approve or remove at the data plane with the passkey (a pending request is rejected only if it
  // was never approved there); claw-auth's row follows.
  const review = async (origin: string, approve: boolean, row?: LlmEndpointRequest) => {
    if (!data?.orgId) return;
    setBusy(origin);
    try {
      if (approve || endpoints.approved.includes(origin)) await reviewLlmEndpoint(userId, data.orgId, origin, approve, row);
      else if (row) await answerLlmEndpointRequest(userId, row, false);
      await load();
    } catch (err) {
      const reason = (err as { reason?: string }).reason ?? "";
      if (reason !== "passkey-cancelled") setError(REFUSAL[reason] ?? (err instanceof ApiError ? err.message : "Couldn't change the endpoint. Try again."));
    } finally {
      setBusy(null);
    }
  };

  return (
    <PageLayout
      header={<PageHeader title="Access requests" description="Agents asking to use connections that aren't their own, and custom LLM endpoints" />}
      body={
        <div className="mx-auto w-full max-w-[860px] space-y-3 px-[20px]">
          {error && <p className="rounded-lg border border-xyne-error-border bg-xyne-error-bg px-4 py-3 text-[13px] text-xyne-error-fg">{error}</p>}
          {data && !data.orgAdmin && <p className="py-6 text-[13px] text-xyne-fg-muted">Only your org's admins grant access to others' connections.</p>}
          {data?.orgAdmin && data.requests.length === 0 && pending.length === 0 && endpoints.approved.length === 0 && <p className="py-6 text-[13px] text-xyne-fg-muted">Nothing is waiting for an admin.</p>}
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
          {pending.map((r) => (
            <section key={r.id} className="rounded-xl border border-xyne-border-subtle bg-xyne-surface p-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="break-all text-[13px] font-semibold text-xyne-fg-primary">{r.origin}</h2>
                  <p className="mt-0.5 text-[12px] text-xyne-fg-muted">A custom LLM endpoint. Approving sends its users' keys and their runs' conversations there.</p>
                </div>
                <div className="flex shrink-0 gap-2">
                  <Button variant="secondary" size="sm" onClick={() => void review(r.origin, false, r)} disabled={busy !== null}>
                    Reject
                  </Button>
                  <Button variant="primary" size="sm" onClick={() => void review(r.origin, true, r)} disabled={busy !== null} aria-busy={busy === r.origin}>
                    {busy === r.origin ? "Approving…" : "Approve with passkey"}
                  </Button>
                </div>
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
                <Button variant="secondary" size="sm" onClick={() => void review(origin, false, rowOf(origin))} disabled={busy !== null} aria-busy={busy === origin}>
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
