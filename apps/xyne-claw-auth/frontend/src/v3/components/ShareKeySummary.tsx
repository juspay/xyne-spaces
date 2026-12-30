/** What sharing a model key does, before the person approves it: whose key it is, and where it goes. */
export function ShareKeySummary({ source, target, agents, copies }: {
  source: string;
  target: string;
  agents: string[];
  /** The key is copied to a new shared key, which takes the passkey; otherwise it is shared already. */
  copies: boolean;
}) {
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-lg border border-xyne-border bg-xyne-surface-sunken px-3 py-2.5 text-[12px]">
      <dt className="text-xyne-fg-tertiary">From</dt>
      <dd className="min-w-0 break-words text-xyne-fg-primary">{source}</dd>
      <dt className="text-xyne-fg-tertiary">To</dt>
      <dd className="min-w-0 break-words text-xyne-fg-primary">Shared key “{target}”</dd>
      <dt className="text-xyne-fg-tertiary">Used by</dt>
      <dd className="min-w-0 break-words text-xyne-fg-primary">{agents.length > 0 ? agents.join(", ") : "No agents selected"}</dd>
      <dd className="col-span-2 text-xyne-fg-tertiary">
        {copies ? "You'll be asked for your passkey to approve this." : "This key is shared already; the selected agents are added to it."}
      </dd>
    </dl>
  );
}
