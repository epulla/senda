// Native alert/confirm/prompt block the page (and every Senda command) until a person answers, so agent tabs swap them out:
// alert → OK, confirm → Cancel (OK while accepting), prompt → Cancel. A dialog opened with user activation (the user's own
// click, or their Allow on a Senda card; Senda's synthetic events never give it) still opens normally, and their answer is recorded.
// These run in the page's MAIN world via scripting.executeScript, so each must be self-contained.
// Page code shares that world and can read or fake the records, so their text is reported as untrusted page content.
export type DialogRecord = { type: 'alert' | 'confirm' | 'prompt'; message: string; answer: 'ok' | 'cancelled' };

// Installs the swap, or puts it back after restoreDialogs (a tab that rejoined 🤖 MCP).
export function installDialogGuard(): void {
  const key = Symbol.for('senda.dialogs');
  const w = window as any;
  if (w[key]) return w[key].install();
  const native = { alert: w.alert, confirm: w.confirm, prompt: w.prompt };
  const records: DialogRecord[] = [];
  const record = (type: DialogRecord['type'], message: unknown, answer: DialogRecord['answer']) =>
    void (records.length < 20 && records.push({ type, message: String(message ?? '').slice(0, 2000), answer }));
  const byUser = () => !!(navigator as any).userActivation?.isActive;
  let accepting = false;
  const ours = {
    alert: (message?: unknown) => {
      if (byUser()) native.alert.call(w, message);
      record('alert', message, 'ok');
    },
    confirm: (message?: unknown) => {
      const ok = byUser() ? !!native.confirm.call(w, message) : accepting;
      record('confirm', message, ok ? 'ok' : 'cancelled');
      return ok;
    },
    prompt: (message?: unknown, value?: unknown) => {
      const answer = byUser() ? native.prompt.call(w, message, value) : null;
      record('prompt', message, answer === null ? 'cancelled' : 'ok');
      return answer;
    },
  };
  const guard = Object.freeze({
    install: () => Object.assign(w, ours),
    take: () => records.splice(0),
    // Gives the browser its own dialogs back, unless the page replaced them since.
    restore: () => {
      for (const name of ['alert', 'confirm', 'prompt'] as const) if (w[name] === ours[name]) w[name] = native[name];
    },
  });
  try {
    Object.defineProperty(w, key, { value: guard });
  } catch {
    return;
  }
  // Senda's runner turns this on only around the one click or key press the user's settings let answer OK, in this document.
  // The page can send it too, but only for its own dialogs, which it could skip asking anyway.
  w.addEventListener('senda:accept-dialogs', (event: Event) => void (accepting = (event as CustomEvent).detail === true));
  guard.install();
}

export function takeDialogs(): DialogRecord[] {
  return (window as any)[Symbol.for('senda.dialogs')]?.take() ?? [];
}

export function restoreDialogs(): void {
  (window as any)[Symbol.for('senda.dialogs')]?.restore();
}
