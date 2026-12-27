import { useState, useEffect } from "react";
import { Save } from "lucide-react";
import type { Agent, AgentLight } from "../../../lib/types";

interface ChainEditorProps {
  agent: Agent;
  userId: string;
  allAgents: AgentLight[];
  onSave: (cfg: Record<string, unknown> | null) => Promise<void>;
  loadConfig: () => Promise<Record<string, unknown> | null>;
}

/** What happens in this person's chat when a run of the agent fails. */
export function ChainEditor({ allAgents, onSave, loadConfig }: ChainEditorProps) {
  const [failureTriggerAgent, setFailureTriggerAgent] = useState("");
  const [escalate, setEscalate] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [loadingCfg, setLoadingCfg] = useState(true);

  useEffect(() => {
    loadConfig().then((data) => {
      const onFailure = (data?.onFailure ?? {}) as { triggerAgent?: string; escalate?: boolean };
      setFailureTriggerAgent(onFailure.triggerAgent ?? "");
      setEscalate(onFailure.escalate ?? false);
      setLoadingCfg(false);
    }).catch(() => setLoadingCfg(false));
  }, [loadConfig]);

  const handleSave = async () => {
    setSaving(true);
    try {
      const onFailure = { ...(failureTriggerAgent ? { triggerAgent: failureTriggerAgent } : {}), ...(escalate ? { escalate } : {}) };
      await onSave(Object.keys(onFailure).length > 0 ? { onFailure } : null);
      setSaved(true);
      setTimeout(() => setSaved(false), 3000);
    } finally {
      setSaving(false);
    }
  };

  if (loadingCfg) return <p className="text-sm text-zinc-400">Loading chain config…</p>;

  const selCls = "w-full rounded-lg border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-700 focus:border-zinc-400 focus:outline-none";

  return (
    <div className="space-y-5">
      <p className="text-xs text-zinc-400">Chain config is saved per-user — other users have their own settings.</p>

      <div className="rounded-xl border border-zinc-200 bg-white p-5">
        <h3 className="mb-4 text-sm font-semibold text-zinc-800">On Failure</h3>
        <div className="space-y-3">
          <label className="flex items-center gap-2 text-sm text-zinc-700">
            <input type="checkbox" checked={escalate} onChange={(e) => setEscalate(e.target.checked)}
              className="rounded border-zinc-300" />
            Escalate — post failure notice in thread
          </label>
          <div>
            <label className="mb-1 block text-xs text-zinc-500">Trigger Agent on Failure</label>
            <select value={failureTriggerAgent} onChange={(e) => setFailureTriggerAgent(e.target.value)} className={selCls}>
              <option value="">— None —</option>
              {allAgents.map((a) => <option key={a.slug} value={a.slug}>{a.name} ({a.slug})</option>)}
            </select>
          </div>
        </div>
      </div>

      <div className="flex items-center gap-3">
        <button onClick={handleSave} disabled={saving}
          className="flex items-center gap-2 rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-700 disabled:opacity-50">
          <Save size={15} />{saving ? "Saving…" : "Save Chain Config"}
        </button>
        {saved && <span className="text-sm text-green-600">✓ Saved</span>}
      </div>
    </div>
  );
}
