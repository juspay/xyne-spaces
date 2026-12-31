/** Whose runs may read the org's repositories from a sandbox: the org's read list, kept by the data plane and changed by org admins with their passkey. */
import { useEffect, useState } from "react";
import { BookOpenIcon, TrashIcon } from "@phosphor-icons/react";

import { changeReadAllowed, listReadAllowed, type OrgDetail, type PushAllowedEntry } from "../../lib/api";
import { passkeyFailureText } from "../../lib/chatFailure";
import { Button } from "./ui/Button";
import { useSnackbar } from "./ui/Snackbar";
import { TextField } from "./ui/TextField";

/** An address, or `*@domain`, as typed; the data plane has the full check. */
const ENTRY = /^(\*|[\w.!#$%&'+/=?^`{|}~-]+)@[a-z\d-]+(\.[a-z\d-]+)+$/i;

export function ReadAllowedCard({ userId, org }: { userId: string; org: OrgDetail }) {
  const { show } = useSnackbar();
  const [entries, setEntries] = useState<PushAllowedEntry[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    // a change made meanwhile has the newer list
    listReadAllowed().then((list) => setEntries((now) => now ?? list), () => setFailed(true));
  }, []);

  const typed = text.trim();
  const entry = typed.toLowerCase();
  const valid = typed.length <= 254 && ENTRY.test(typed);
  const personOf = (id: string) => {
    const member = org.members.find((m) => m.userId === id);
    return member ? member.name || member.email : id;
  };

  async function change(kind: "add" | "remove", target: string) {
    setSaving(true);
    try {
      setEntries(await changeReadAllowed(userId, org.id, kind, target));
      if (kind === "add") setText("");
      show({ variant: "success", title: kind === "add" ? `Added ${target}` : `Removed ${target}` });
    } catch (e) {
      const title = passkeyFailureText(e, `Failed to ${kind} ${target}`);
      if (title) show({ variant: "error", title });
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="mt-6 rounded-lg border border-xyne-border-subtle p-4">
      <div className="flex items-start gap-2">
        <BookOpenIcon size={17} className="mt-0.5 shrink-0 text-xyne-fg-secondary" />
        <div>
          <h2 className="text-[13px] font-semibold text-xyne-fg-primary">Who can read the org's repos</h2>
          <p className="mt-1 text-[12px] text-xyne-fg-muted">
            Agent runs and scheduled jobs of these people can read the org's repositories in a sandbox. So can people who can push. Everyone else, and automations, get no repositories.
          </p>
        </div>
      </div>

      <form
        className="mt-4 flex flex-wrap items-end gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (valid && !saving) void change("add", entry);
        }}
      >
        <div className="min-w-[260px] flex-1">
          <TextField
            label="Email address, or *@domain for everyone there"
            placeholder="asha@example.com or *@example.com"
            autoComplete="off"
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        </div>
        <Button type="submit" variant="primary" size="sm" disabled={saving || !valid}>
          Add
        </Button>
      </form>
      {valid && entry.startsWith("*@") && (
        <p className="mt-2 text-[12px] text-xyne-fg-secondary">
          Everyone at {entry.slice(2)} will be able to read the org's repositories. If people outside {org.name} have addresses there too, add single addresses instead.
        </p>
      )}

      <div className="mt-4 divide-y divide-xyne-border-subtle rounded-lg border border-xyne-border-subtle">
        {failed && entries === null ? (
          <p className="px-4 py-3 text-[12px] text-xyne-fg-muted">Couldn't load the list. Reload the page to try again.</p>
        ) : entries === null ? (
          <p className="px-4 py-3 text-[12px] text-xyne-fg-muted">Loading…</p>
        ) : entries.length === 0 ? (
          <p className="px-4 py-3 text-[12px] text-xyne-fg-muted">Nobody yet, so only people who can push get the repositories.</p>
        ) : (
          entries.map((e) => (
            <div key={e.entry} className="flex items-center gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <div className="truncate text-[13px] font-medium text-xyne-fg-primary">{e.entry}</div>
                <div className="truncate text-[12px] text-xyne-fg-muted">Added by {personOf(e.addedBy)}</div>
              </div>
              <Button variant="ghost" size="sm" disabled={saving} aria-label={`Remove ${e.entry}`} onClick={() => void change("remove", e.entry)}>
                <TrashIcon size={16} />
              </Button>
            </div>
          ))
        )}
      </div>
    </section>
  );
}
