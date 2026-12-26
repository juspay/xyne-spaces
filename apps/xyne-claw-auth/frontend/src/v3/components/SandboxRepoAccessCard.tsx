/** Which sandbox profiles that list repos the org has: kept by the data plane and changed by org admins with their passkey. */
import { useEffect, useState } from "react";
import { PackageIcon, TrashIcon } from "@phosphor-icons/react";

import { gitScopeReposForProfile } from "../../../../../../packages/xyne-claw-shared/src/git-scope/repos";
import {
  addSandboxRepoAccess,
  listSandboxRepoAccess,
  listSandboxRepoConfigs,
  removeSandboxRepoAccess,
  type OrgDetail,
  type SandboxRepoAccess,
  type SandboxRepoConfigRow,
} from "../../lib/api";
import { passkeyFailureText } from "../../lib/chatFailure";
import { Button } from "./ui/Button";
import { useSnackbar } from "./ui/Snackbar";
import { TextField } from "./ui/TextField";

const RUNNING_KEEP = "Sandboxes already running keep their access until they end.";

/** The repos of `config` as host/owner/name; none when one can't be read. */
function reposOf(config: Parameters<typeof gitScopeReposForProfile>[0]): string[] {
  try {
    return gitScopeReposForProfile(config);
  } catch {
    return [];
  }
}

export function SandboxRepoAccessCard({ userId, org }: { userId: string; org: OrgDetail }) {
  const { show } = useSnackbar();
  const [profiles, setProfiles] = useState<SandboxRepoAccess[] | null>(null);
  const [known, setKnown] = useState<SandboxRepoConfigRow[]>([]);
  const [failed, setFailed] = useState(false);
  const [key, setKey] = useState("");
  const [template, setTemplate] = useState("");
  const [repoText, setRepoText] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    // a change made meanwhile has the newer list
    listSandboxRepoAccess().then((list) => setProfiles((now) => now ?? list), () => setFailed(true));
    // only fills the form in, so without it the fields are typed
    listSandboxRepoConfigs(userId).then((rows) => setKnown(rows.filter((row) => row.ownConfig && reposOf(row.ownConfig).length > 0)), () => {});
  }, [userId]);

  const profile = key.trim();
  const disk = template.trim();
  const lines = repoText.split(/\s+/).filter(Boolean);
  const repos = reposOf({ auxRepos: lines.map((url) => ({ url })) });
  const valid = !!profile && !!disk && !/\s/.test(profile + disk) && repos.length > 0;
  const personOf = (id: string) => {
    const member = org.members.find((m) => m.userId === id);
    return member ? member.name || member.email : id;
  };

  function pick(value: string) {
    setKey(value);
    const config = known.find((row) => row.key === value)?.ownConfig;
    if (!config) return;
    setTemplate(String(config["template"] ?? ""));
    setRepoText(reposOf(config).join("\n"));
  }

  async function change(kind: "add" | "remove", name: string, done: Promise<SandboxRepoAccess[]>) {
    setSaving(true);
    try {
      setProfiles(await done);
      if (kind === "add") for (const clear of [setKey, setTemplate, setRepoText]) clear("");
      show(kind === "add" ? { variant: "success", title: `Added ${name}` } : { variant: "success", title: `Removed ${name}`, description: RUNNING_KEEP });
    } catch (e) {
      const title = passkeyFailureText(e, `Failed to ${kind} ${name}`);
      if (title) show({ variant: "error", title });
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="mt-6 rounded-lg border border-xyne-border-subtle p-4">
      <div className="flex items-start gap-2">
        <PackageIcon size={17} className="mt-0.5 shrink-0 text-xyne-fg-secondary" />
        <div>
          <h2 className="text-[13px] font-semibold text-xyne-fg-primary">Repositories sandboxes can use</h2>
          <p className="mt-1 text-[12px] text-xyne-fg-muted">
            Agents get a sandbox with these repositories. A profile that isn't listed here isn't available in {org.name}. After you remove one, sandboxes already running keep their access until they end.
          </p>
        </div>
      </div>

      <form
        className="mt-4 flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (valid && !saving) void change("add", profile, addSandboxRepoAccess(userId, org.id, { profile, template: disk, repos }));
        }}
      >
        <div className="grid gap-3 md:grid-cols-2">
          <TextField label="Sandbox profile" placeholder="my-app" autoComplete="off" list="sandbox-repo-profiles" value={key} onChange={(event) => pick(event.target.value)} />
          <TextField label="Template" placeholder="my-app-workspace-template" autoComplete="off" value={template} onChange={(event) => setTemplate(event.target.value)} />
        </div>
        <datalist id="sandbox-repo-profiles">
          {known.map((row) => <option key={row.key} value={row.key} />)}
        </datalist>
        <TextField
          label="Repositories, one per line"
          placeholder="github.com/acme/my-app"
          multiline
          rows={2}
          value={repoText}
          error={lines.length > 0 && repos.length === 0 ? "Write each as host/owner/name, such as github.com/acme/my-app." : undefined}
          onChange={(event) => setRepoText(event.target.value)}
        />
        <Button type="submit" variant="primary" size="sm" className="self-start" disabled={saving || !valid}>
          Add
        </Button>
      </form>

      <div className="mt-4 divide-y divide-xyne-border-subtle rounded-lg border border-xyne-border-subtle">
        {failed && profiles === null ? (
          <p className="px-4 py-3 text-[12px] text-xyne-fg-muted">Couldn't load the list. Reload the page to try again.</p>
        ) : profiles === null ? (
          <p className="px-4 py-3 text-[12px] text-xyne-fg-muted">Loading…</p>
        ) : profiles.length === 0 ? (
          <p className="px-4 py-3 text-[12px] text-xyne-fg-muted">None yet, so no sandbox comes with a repository.</p>
        ) : (
          profiles.map((p) => (
            <div key={p.profile} className="flex items-center gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <div className="truncate text-[13px] font-medium text-xyne-fg-primary">{p.profile}</div>
                <div className="break-words text-[12px] text-xyne-fg-secondary">{p.repos.join(", ")}</div>
                <div className="truncate text-[12px] text-xyne-fg-muted">{p.template} · Added by {personOf(p.addedBy)}</div>
              </div>
              <Button
                variant="ghost"
                size="sm"
                disabled={saving}
                aria-label={`Remove ${p.profile}`}
                onClick={() => void change("remove", p.profile, removeSandboxRepoAccess(userId, org.id, p.profile))}
              >
                <TrashIcon size={16} />
              </Button>
            </div>
          ))
        )}
      </div>
    </section>
  );
}
