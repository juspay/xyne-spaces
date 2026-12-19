import { useCallback, useEffect, useState } from "react";
import { getXyneColleagueConfig, saveXyneColleagueConfig, type XyneColleagueConfig } from "../../lib/api";
import { Badge } from "./ui/Badge";
import { Button } from "./ui/Button";
import { useSnackbar } from "./ui/Snackbar";

interface Props {
  userId: string;
}

interface Drafts {
  voicePrompt: string;
  routerPrompt: string;
}

type PromptKey = keyof Drafts;

const PROMPTS: { key: PromptKey; label: string; hint: string }[] = [
  {
    key: "voicePrompt",
    label: "Voice prompt",
    hint: "The voice's persona. Today's date and the call so far are added after it.",
  },
  {
    key: "routerPrompt",
    label: "Router prompt",
    hint: "Decides what each turn asks for. Keep its reply format: JSON with intent agent, none, stop or clear, and a label.",
  },
];

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function toDrafts(config: XyneColleagueConfig): Drafts {
  return { voicePrompt: config.voicePrompt ?? "", routerPrompt: config.routerPrompt ?? "" };
}

export function XyneColleagueTab({ userId }: Props) {
  const { show: showSnackbar } = useSnackbar();
  const [config, setConfig] = useState<XyneColleagueConfig | null>(null);
  const [drafts, setDrafts] = useState<Drafts>({ voicePrompt: "", routerPrompt: "" });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const loaded = await getXyneColleagueConfig(userId);
      setConfig(loaded);
      setDrafts(toDrafts(loaded));
    } catch (err) {
      setLoadError(errorText(err));
      showSnackbar({ variant: "error", title: "Failed to load Xyne Colleague prompts", description: errorText(err) });
    } finally {
      setLoading(false);
    }
  }, [userId, showSnackbar]);

  useEffect(() => {
    void load();
  }, [load]);

  const dirty = config !== null && PROMPTS.some(({ key }) => drafts[key] !== (config[key] ?? ""));

  const save = async () => {
    setSaveError(null);
    setSaving(true);
    try {
      // An empty prompt is stored as null, which means the built-in one.
      const saved = await saveXyneColleagueConfig(userId, {
        voicePrompt: drafts.voicePrompt.trim() || null,
        routerPrompt: drafts.routerPrompt.trim() || null,
      });
      setConfig(saved);
      setDrafts(toDrafts(saved));
      showSnackbar({ variant: "success", title: "Saved Xyne Colleague prompts" });
    } catch (err) {
      setSaveError(errorText(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <p className="max-w-2xl text-[13px] text-xyne-fg-muted">
        The prompts Xyne Colleague uses on calls. Changes apply from the next call. An empty prompt uses the built-in
        one.
      </p>

      {loading && <div className="text-[13px] text-xyne-fg-muted">Loading…</div>}
      {!loading && loadError && (
        <div className="flex items-center gap-3">
          <div role="alert" className="text-[12px] text-xyne-error-fg">
            {loadError}
          </div>
          <Button variant="secondary" size="sm" onClick={() => void load()}>
            Retry
          </Button>
        </div>
      )}

      {!loading && config && (
        <>
          {PROMPTS.map(({ key, label, hint }) => (
            <div key={key} className="flex flex-col gap-2 rounded-lg border border-xyne-border p-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <label htmlFor={`xyne-colleague-${key}`} className="text-[14px] font-semibold">
                    {label}
                  </label>
                  <Badge
                    as="span"
                    size="sm"
                    variant={config[key] !== null ? "info" : "neutral"}
                    label={config[key] !== null ? "Custom" : "Built-in"}
                  />
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={saving || drafts[key] === ""}
                  onClick={() => setDrafts({ ...drafts, [key]: "" })}
                >
                  Use built-in
                </Button>
              </div>
              <div className="text-[12px] text-xyne-fg-muted">{hint}</div>
              <textarea
                id={`xyne-colleague-${key}`}
                value={drafts[key]}
                onChange={(e) => setDrafts({ ...drafts, [key]: e.target.value })}
                spellCheck={false}
                placeholder="Empty: the built-in prompt is used."
                className="min-h-[360px] w-full rounded-md border border-xyne-border bg-xyne-surface-subtle p-3 font-mono text-[12px] leading-5 outline-none focus:border-xyne-border-strong"
              />
            </div>
          ))}

          {saveError && (
            <div role="alert" className="text-[12px] text-xyne-error-fg">
              {saveError}
            </div>
          )}

          <div className="flex items-center justify-between gap-2">
            <div className="text-[12px] text-xyne-fg-muted">
              {config.updatedAt &&
                `Last saved ${new Date(config.updatedAt).toLocaleString()}${
                  config.updatedByUserId ? ` by ${config.updatedByUserId}` : ""
                }`}
            </div>
            <Button variant="primary" size="sm" disabled={!dirty || saving} onClick={() => void save()}>
              {saving ? "Saving…" : "Save"}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
