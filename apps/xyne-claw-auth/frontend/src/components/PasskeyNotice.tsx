import { useEffect, useState } from "react";
import { onAdminPasskey } from "../lib/api";

/** While an admin's passkey prompt is open, says what it approves. One for every page, old and new. */
export function PasskeyNotice() {
  const [words, setWords] = useState<string | null>(null);
  useEffect(() => onAdminPasskey((asked) => {
    setWords(asked);
    return () => setWords(null);
  }), []);
  if (!words) return null;
  return (
    <div role="status" className="fixed bottom-4 right-4 z-[9999] max-h-[60vh] max-w-sm overflow-y-auto rounded-lg border border-zinc-700 bg-zinc-900 px-4 py-3 text-zinc-100 shadow-lg">
      <p className="text-[13px] font-semibold">Confirm with your passkey</p>
      <p className="mt-0.5 break-words text-[12px] text-zinc-300">To {words}.</p>
    </div>
  );
}
