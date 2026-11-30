// Native alert/confirm/prompt block the page (and every Senda command) until a person answers, so agent tabs swap them out.
// These run in the page's MAIN world via scripting.executeScript, so each must be self-contained.
export type DialogRecord = { type: 'alert' | 'confirm' | 'prompt'; message: string; answer: 'ok' | 'cancelled' | 'accepted' };

// alert → OK, confirm → Cancel, prompt → Cancel; each is recorded for the next command's result.
// An armed message (approved by the user) is accepted once instead; disarm drops it (a new command started).
export function installDialogGuard(disarm = false): void {
  const key = Symbol.for('senda.dialogs');
  const existing = (window as any)[key];
  if (existing) return void (disarm && existing.arm(null));
  const records: DialogRecord[] = [];
  let armed: { message: string; text?: string; until: number } | null = null;
  const claim = (message: unknown) => {
    const text = String(message ?? '');
    if (!armed || armed.message !== text || Date.now() > armed.until) return null;
    const accepted = armed;
    armed = null;
    return accepted;
  };
  const record = (type: DialogRecord['type'], message: unknown, answer: DialogRecord['answer']) =>
    records.push({ type, message: String(message ?? '').slice(0, 500), answer });
  window.alert = (message?: unknown) => void record('alert', message, 'ok');
  window.confirm = (message?: string) => {
    const accepted = claim(message);
    record('confirm', message, accepted ? 'accepted' : 'cancelled');
    return !!accepted;
  };
  window.prompt = (message?: string, value?: string) => {
    const accepted = claim(message);
    record('prompt', message, accepted ? 'accepted' : 'cancelled');
    return accepted ? (accepted.text ?? value ?? '') : null;
  };
  Object.defineProperty(window, key, {
    value: {
      take: () => records.splice(0),
      arm: (message: string | null, text?: string) => (armed = message === null ? null : { message, text, until: Date.now() + 10_000 }),
    },
  });
}

export function takeDialogs(): DialogRecord[] {
  return (window as any)[Symbol.for('senda.dialogs')]?.take() ?? [];
}

// null disarms. text is null when not given (executeScript can't pass undefined).
export function armDialog(message: string | null, text?: string | null): boolean {
  const guard = (window as any)[Symbol.for('senda.dialogs')];
  guard?.arm(message, text ?? undefined);
  return !!guard;
}
