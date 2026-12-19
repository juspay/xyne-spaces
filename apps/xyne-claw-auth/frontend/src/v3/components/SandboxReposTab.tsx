import { useCallback, useEffect, useState } from "react";
import { listSandboxRepoConfigs, setSandboxRepoEnabled, type SandboxRepoConfigRow } from "../../lib/api";
import { Badge } from "./ui/Badge";
import { Switch } from "./ui/Switch";
import { useSnackbar } from "./ui/Snackbar";
import { adminPasskeyFailureText } from "../../lib/chatFailure";

/**
 * The org's sandbox profiles, to look at and to switch on or off. Nothing else changes here: a change is a request
 * another admin of the org approves (Spaces, Environments), a built-in changes in code, and no profile is deleted. On asks for the
 * admin's passkey; off doesn't.
 */

interface Props {
  userId: string;
}

function errorText(err: unknown): string {
  return adminPasskeyFailureText(err) ?? (err instanceof Error ? err.message : String(err));
}

/** Where this profile comes from, and how it is changed. */
function origin(row: SandboxRepoConfigRow): { label: string; text: string } {
  if (row.hasDefault && row.source === "default") return { label: "Default", text: "Built in. It changes in code." };
  if (row.hasDefault) return { label: "Override", text: "A stored copy in place of the built-in one. To go back to the built-in, reset it in Spaces, Environments." };
  if (row.generated) return { label: "Generated", text: "Made from an approved request. To change it, ask in Spaces, Environments." };
  return { label: "Custom", text: "To change it, ask in Spaces, Environments." };
}

export function SandboxReposTab({ userId }: Props) {
  const { show: showSnackbar } = useSnackbar();
  const [rows, setRows] = useState<SandboxRepoConfigRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [switching, setSwitching] = useState(false);

  const load = useCallback(async () => {
    try {
      setRows(await listSandboxRepoConfigs(userId));
    } catch (err) {
      showSnackbar({ variant: "error", title: "Failed to load sandbox repos", description: errorText(err) });
    } finally {
      setLoading(false);
    }
  }, [userId, showSnackbar]);

  useEffect(() => {
    void load();
  }, [load]);

  const selected = rows.find((row) => row.key === selectedKey) ?? null;

  const switchTo = async (row: SandboxRepoConfigRow, enabled: boolean) => {
    setSwitching(true);
    try {
      await setSandboxRepoEnabled(userId, row, enabled);
      showSnackbar({ variant: "success", title: `"${row.key}" is ${enabled ? "on" : "off"}`, description: "Agents pick it up within about a minute." });
      await load();
    } catch (err) {
      showSnackbar({ variant: "error", title: `Could not switch "${row.key}" ${enabled ? "on" : "off"}`, description: errorText(err) });
    } finally {
      setSwitching(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <p className="max-w-2xl text-[13px] text-xyne-fg-muted">
        Sandbox repositories used by <code>sandbox-repo-setup</code> and the agent &quot;Sandbox repository&quot; pin. Here
        you can look at them and switch them on or off; one that is off is hidden from agents, and turning it on again asks
        for your passkey. To change one or add a new
        one, go to Environments in Spaces: another admin of your organization approves it.
      </p>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[320px_1fr]">
        <div className="flex flex-col overflow-hidden rounded-lg border border-xyne-border">
          {loading && <div className="p-4 text-[13px] text-xyne-fg-muted">Loading…</div>}
          {!loading && rows.length === 0 && <div className="p-4 text-[13px] text-xyne-fg-muted">No repos configured.</div>}
          {!loading &&
            rows.map((row) => (
              <button
                key={row.key}
                type="button"
                aria-pressed={row.key === selectedKey}
                onClick={() => setSelectedKey(row.key)}
                className={`flex items-center justify-between gap-2 border-b border-xyne-border px-3 py-2 text-left text-[13px] last:border-b-0 hover:bg-xyne-surface-subtle ${
                  row.key === selectedKey ? "bg-xyne-surface-subtle" : ""
                }`}
              >
                <span className="truncate font-medium">{row.key}</span>
                <span className="flex shrink-0 gap-1">
                  <Badge as="span" size="sm" variant={row.source === "database" ? "info" : "neutral"} label={origin(row).label} />
                  {row.source === "database" && !row.hasDefault && !row.workspaceId && (
                    <Badge as="span" size="sm" variant="warning" label="Unowned" />
                  )}
                  {!row.enabled ? (
                    <Badge as="span" size="sm" variant="warning" label="Off" />
                  ) : (
                    !row.active && <Badge as="span" size="sm" variant="warning" label="Not used" />
                  )}
                </span>
              </button>
            ))}
        </div>

        <div className="rounded-lg border border-xyne-border p-4">
          {!selected && <div className="text-[13px] text-xyne-fg-muted">Select a repo to look at it.</div>}
          {selected && (
            <div className="flex flex-col gap-3">
              <div className="flex items-center gap-2 text-[14px] font-semibold">
                {selected.key}
                {selected.updatedAt && (
                  <span className="text-[12px] font-normal text-xyne-fg-muted">updated {new Date(selected.updatedAt).toLocaleString()}</span>
                )}
              </div>
              <p className="text-[12px] text-xyne-fg-muted">{origin(selected).text}</p>
              <label className="flex items-center gap-2 text-[13px]">
                <Switch
                  checked={selected.enabled}
                  disabled={switching}
                  onChange={(enabled) => void switchTo(selected, enabled)}
                  ariaLabel={`"${selected.key}" on or off`}
                />
                {selected.enabled ? "On" : "Off"}
              </label>
              <pre
                aria-label="Repo setup config JSON"
                className="max-h-[560px] w-full overflow-auto rounded-md border border-xyne-border bg-xyne-surface-subtle p-3 font-mono text-[12px] leading-5"
              >
                {JSON.stringify(selected.config, null, 2)}
              </pre>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
