/**
 * Asks for the code emailed when a first passkey is set up (device.ts registerPasskey), the same
 * way in the Claw frontend and the dashboard. A native modal <dialog>: it sits above any dialog
 * already open, and passkeys are set up from many places that have no screen of their own.
 */
import { HttpError } from "./util";

/** Refusals that leave the dialog open, to try again or send another code. */
const RETRY: Record<string, string> = {
  "code-wrong": "That code isn't right. Check the latest email.",
  "code-tries-used": "Too many tries. Send a new code.",
  "code-just-sent": "A code was just sent. Wait a minute before sending another.",
  "too-many-codes": "No more codes can be sent for now. Use the last one, or start again later.",
  "email-not-sent": "The email couldn't be sent. Try again.",
};

const STYLE = `
.claw-code{pointer-events:auto;width:min(360px,calc(100vw - 32px));box-sizing:border-box;margin:auto;padding:20px;border:1px solid color-mix(in srgb,CanvasText 18%,Canvas);border-radius:12px;background:Canvas;color:CanvasText;font:14px/1.45 system-ui,sans-serif}
.claw-code::backdrop{background:rgb(0 0 0/.45)}
.claw-code h2{margin:0 0 6px;font-size:16px;font-weight:600}
.claw-code p{margin:0 0 12px}
.claw-code input{width:100%;box-sizing:border-box;padding:10px;border:1px solid color-mix(in srgb,CanvasText 35%,Canvas);border-radius:8px;background:Canvas;color:CanvasText;font:20px/1.2 ui-monospace,monospace;letter-spacing:.3em;text-align:center}
.claw-code [role=status]{min-height:20px;margin:8px 0;font-size:13px}
.claw-code div{display:flex;flex-wrap:wrap;gap:8px}
.claw-code button{padding:7px 12px;border:1px solid color-mix(in srgb,CanvasText 25%,Canvas);border-radius:8px;background:Canvas;color:CanvasText;font:inherit;cursor:pointer}
.claw-code button[type=submit]{margin-left:auto;background:CanvasText;color:Canvas}
.claw-code button:disabled{opacity:.5;cursor:default}
.claw-code :focus-visible{outline:2px solid Highlight;outline-offset:2px}`;

export type CodePrompt = {
  /** The address it went to, partly hidden. */
  sentTo: string;
  /** Resolves when the code is right. */
  confirm: (code: string) => Promise<void>;
  resend: () => Promise<void>;
};

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]>, ...children: Node[]): HTMLElementTagNameMap[K] {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
}

/** Resolves once the emailed code is confirmed; rejects with HttpError "passkey-cancelled" when closed. */
export function promptForCode({ sentTo, confirm, resend }: CodePrompt): Promise<void> {
  return new Promise((resolve, reject) => {
    const input = el("input", { type: "text", inputMode: "numeric", autocomplete: "one-time-code", maxLength: 6, pattern: "[0-9]{6}", required: true, ariaLabel: "6-digit code" });
    const status = el("p", {});
    status.setAttribute("role", "status");
    const again = el("button", { type: "button", textContent: "Send a new code" });
    const cancel = el("button", { type: "button", textContent: "Cancel" });
    const submit = el("button", { type: "submit", textContent: "Confirm" });
    const form = el("form", {},
      el("h2", { textContent: "Check your email" }),
      el("p", { textContent: `Enter the 6-digit code sent to ${sentTo} to finish setting up your passkey.` }),
      input, status, el("div", {}, again, cancel, submit));
    const dialog = el("dialog", { className: "claw-code", ariaLabel: "Check your email" }, el("style", { textContent: STYLE }), form);
    // An open app dialog pulls focus back when it sees focus land outside it.
    for (const type of ["focusin", "pointerdown", "keydown"]) dialog.addEventListener(type, (e) => e.stopPropagation());

    // Escape is this dialog's: one open underneath listens for it on the document.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      // A second Escape closes a dialog whatever its cancel event says: not while a code is checked.
      if (cancel.disabled) e.preventDefault();
    };
    window.addEventListener("keydown", onKey, true);
    const finish = (settle: () => void) => {
      window.removeEventListener("keydown", onKey, true);
      dialog.close(); // gives the focus back
      dialog.remove(); // before its close event, which then does nothing
      settle();
    };
    const run = async (work: () => Promise<void>, done: () => void) => {
      // Cancel too: a code being checked may already have saved the passkey.
      const buttons = [again, cancel, submit];
      for (const b of buttons) b.disabled = true;
      status.textContent = "";
      try {
        await work();
        done();
      } catch (err) {
        const text = err instanceof HttpError && err.status < 500 ? RETRY[err.reason] : "Couldn't reach Claw. Try again.";
        // Anything else can't be fixed here: the code ran out, or a passkey was set up meanwhile.
        if (!text) return finish(() => reject(err));
        status.textContent = text;
        input.select();
      } finally {
        for (const b of buttons) b.disabled = false;
      }
    };
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      void run(() => confirm(input.value), () => finish(resolve));
    });
    again.addEventListener("click", () => void run(resend, () => {
      input.value = "";
      input.focus();
      status.textContent = "A new code was sent. The old one no longer works.";
    }));
    const closed = () => finish(() => reject(new HttpError(400, "passkey-cancelled")));
    cancel.addEventListener("click", closed);
    dialog.addEventListener("cancel", (e) => {
      e.preventDefault();
      if (!cancel.disabled) closed();
    });
    // Closed any other way: still settle, or the approval would wait forever.
    dialog.addEventListener("close", () => {
      if (dialog.isConnected) closed();
    });
    document.body.append(dialog);
    dialog.showModal();
    input.focus();
  });
}
