// Native alert/confirm/prompt block the page (and every Senda command) until a person answers, so agent tabs swap them out.
// These run in the page's MAIN world via scripting.executeScript, so each must be self-contained.
// Page code shares that world: every call needs the background's secret (never visible to the page), the registry is frozen
// and non-configurable, and a page that faked or pre-empted it only controls its own dialogs, which it could answer anyway.
export type DialogType = 'alert' | 'confirm' | 'prompt';
export type DialogRecord = { type: DialogType; message: string; answer: 'ok' | 'cancelled' | 'accepted' };

// alert → OK, confirm → Cancel, prompt → Cancel; each is recorded for the next command's result.
// disarm drops an approved accept (a new command started). Returns false if the page blocks installing.
export function installDialogGuard(secret: string, disarm = false): boolean {
  const key = Symbol.for('senda.dialogs');
  const w = window as any;
  if (!w[key]) {
    const guards = new Map<string, unknown>();
    try {
      Object.defineProperty(w, key, {
        value: Object.freeze({ get: (s: string) => guards.get(s), set: (s: string, g: unknown) => void (guards.has(s) || guards.set(s, g)) }),
      });
    } catch {
      return false;
    }
  }
  const existing = w[key].get(secret);
  if (existing) {
    if (disarm) existing.arm(null);
    return true;
  }
  const native = { alert: w.alert, confirm: w.confirm, prompt: w.prompt };
  const records: DialogRecord[] = [];
  let armed: { type: DialogType; message: string; text: string | null } | null = null;
  const limit = (message: unknown) => String(message ?? '').slice(0, 2000);
  const claim = (type: DialogType, message: string) => {
    const accepted = armed && armed.type === type && armed.message === message ? armed : null;
    armed = null;
    return accepted;
  };
  const ours = {
    alert: (message?: unknown) => void records.push({ type: 'alert', message: limit(message), answer: 'ok' }),
    confirm: (message?: unknown) => {
      const accepted = claim('confirm', limit(message));
      records.push({ type: 'confirm', message: limit(message), answer: accepted ? 'accepted' : 'cancelled' });
      return !!accepted;
    },
    prompt: (message?: unknown) => {
      const accepted = claim('prompt', limit(message));
      records.push({ type: 'prompt', message: limit(message), answer: accepted ? 'accepted' : 'cancelled' });
      return accepted ? accepted.text : null;
    },
  };
  Object.assign(w, ours);
  w[key].set(
    secret,
    Object.freeze({
      take: () => records.splice(0),
      arm: (next: typeof armed) => (armed = next),
      // Puts the browser's own dialogs back, unless the page replaced them since.
      restore: () => {
        for (const name of ['alert', 'confirm', 'prompt'] as const) if (w[name] === ours[name]) w[name] = native[name];
        armed = null;
      },
    }),
  );
  return true;
}

export function takeDialogs(secret: string): DialogRecord[] | null {
  return (window as any)[Symbol.for('senda.dialogs')]?.get(secret)?.take() ?? null;
}

// Accepts the next dialog only if it is this exact type and message; null disarms. False when this page has no guard.
export function armDialog(secret: string, next: { type: 'confirm' | 'prompt'; message: string; text: string | null } | null): boolean {
  const guard = (window as any)[Symbol.for('senda.dialogs')]?.get(secret);
  guard?.arm(next);
  return !!guard;
}

export function restoreDialogs(secret: string): void {
  (window as any)[Symbol.for('senda.dialogs')]?.get(secret)?.restore();
}
