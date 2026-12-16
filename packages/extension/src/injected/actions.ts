import type { FoundRef } from './snapshot';
// clickRef/typeRef run via scripting.executeScript, so they can't import: they use the input helpers
// the background injects first with /runner.js (see entrypoints/runner.ts), and refs through snapshotPage's __sendaFindRef.
// origin: the site the user approved; the action is skipped if this document is now another site. Opaque origins all
// serialize to "null", so "null" never counts as the same site.
// generation: the ref numbering published with the map the ref was resolved from; if the page now has another, the ref is stale.
export function clickRef(ref: string, origin?: string, generation?: string | null, accept = false): { reResolved?: true } | 'ORIGIN_CHANGED' | 'STALE' | null {
  if (origin && (self.origin !== origin || origin === 'null')) return 'ORIGIN_CHANGED';
  if (generation != null && ((globalThis as any).__sendaIssued?.generation ?? '') !== generation) return 'STALE';
  const { el, reResolved } = ((globalThis as any).__sendaFindRef?.(ref) ?? { el: null }) as FoundRef;
  if (!el) return null;
  (globalThis as any).__sendaInput.markAction(el);
  // The page's handlers run inside realClick, so only a confirm this click opens right away gets OK.
  if (accept) dispatchEvent(new CustomEvent('senda:accept-dialogs', { detail: true }));
  try {
    (globalThis as any).__sendaInput.realClick(el);
  } finally {
    if (accept) dispatchEvent(new CustomEvent('senda:accept-dialogs', { detail: false }));
  }
  return reResolved ? { reResolved } : {};
}
export function probeKeyTarget(marker: string, ref?: string, generation?: string) {
  if (ref && generation != null && ((globalThis as any).__sendaIssued?.generation ?? '') !== generation)
    return { missing: false, stale: true, focusFailed: false, label: '', formField: false };
  const { el: referenced, reResolved } = ref ? ((globalThis as any).__sendaFindRef?.(ref) ?? { el: null }) as FoundRef : { el: undefined, reResolved: undefined };
  if (ref && !referenced) return { missing: true, focusFailed: false, label: '', formField: false };
  referenced?.focus();
  const active = document.activeElement as HTMLElement;
  if (ref && active !== referenced) return { missing: false, focusFailed: true, label: '', formField: false };
  // The exact element stays in Senda's isolated world until pressKeyRef, out of the page's reach.
  ((globalThis as any).__sendaKeyTargets ??= {})[marker] = active;
  const pageRoot = active === document.body || active === document.documentElement;
  const textInput = active.matches(
    'input:not([type]),input[type=text],input[type=search],input[type=url],input[type=tel],input[type=email],input[type=password],input[type=date],input[type=month],input[type=week],input[type=time],input[type=datetime-local],input[type=number]',
  );
  const labelledBy = active
    .getAttribute('aria-labelledby')
    ?.split(/\s+/)
    .map((id) => document.getElementById(id)?.textContent?.trim())
    .filter(Boolean)
    .join(' ');
  const labels = active instanceof HTMLInputElement
    ? [...(active.labels || [])].map((label) => label.textContent?.trim()).filter(Boolean).join(' ')
    : '';
  return {
    missing: false,
    focusFailed: false,
    label: pageRoot
      ? ''
      : active.getAttribute('aria-label') ||
        labelledBy ||
        labels ||
        active.textContent?.trim() ||
        (active as HTMLInputElement).value ||
        active.getAttribute('title') ||
        '',
    formField: !!textInput && !!(active as HTMLInputElement).form,
    reResolved,
  };
}
export function pressKeyRef(key: string, marker: string, origin?: string, generation?: string | null, accept = false): string {
  const targets = ((globalThis as any).__sendaKeyTargets ?? {}) as Record<string, HTMLElement>;
  const marked = targets[marker];
  delete targets[marker];
  if (origin && (self.origin !== origin || origin === 'null')) return 'ORIGIN_CHANGED';
  if (generation != null && ((globalThis as any).__sendaIssued?.generation ?? '') !== generation) return 'STALE';
  if (!marked?.isConnected) return 'FOCUS_MOVED';
  const active = document.activeElement;
  const approvalFocused =
    active instanceof HTMLElement &&
    (active.matches('senda-approval') || !!active.closest('senda-approval'));
  if (active !== marked) {
    if (active !== document.body && active !== document.documentElement && !approvalFocused) {
      return 'FOCUS_MOVED';
    }
    marked.focus();
    if (document.activeElement !== marked) {
      return 'FOCUS_MOVED';
    }
  }
  if (document.activeElement !== marked) {
    return 'FOCUS_MOVED';
  }
  (globalThis as any).__sendaInput.markAction(marked);
  if (accept) dispatchEvent(new CustomEvent('senda:accept-dialogs', { detail: true }));
  try {
    return (globalThis as any).__sendaInput.pressKeyAction(key);
  } finally {
    if (accept) dispatchEvent(new CustomEvent('senda:accept-dialogs', { detail: false }));
  }
}
export async function typeRef(
  ref: string,
  text: string | string[],
  submit = false,
  selectOnly = false,
  origin?: string,
  generation?: string | null,
): Promise<{ ok: boolean; value?: string; selected?: string[]; error?: string; detached?: true; reResolved?: true } | 'ORIGIN_CHANGED' | 'STALE'> {
  if (origin && (self.origin !== origin || origin === 'null')) return 'ORIGIN_CHANGED';
  if (generation != null && ((globalThis as any).__sendaIssued?.generation ?? '') !== generation) return 'STALE';
  const { el, reResolved } = ((globalThis as any).__sendaFindRef?.(ref) ?? { el: null }) as FoundRef;
  if (!el) return { ok: false };
  const input = (globalThis as any).__sendaInput;
  // A submit is watched on the form's submit button, which is what pages turn into a spinner.
  const markSubmit = (form: HTMLFormElement | null) =>
    input.markAction(form?.querySelector('button:not([type=button]):not([type=reset]),input[type=submit]') ?? el);
  if (el instanceof HTMLSelectElement) {
    let selected: string[];
    try {
      selected = input.chooseOption(el, text);
    } catch (error) {
      return { ok: true, error: (error as Error).message };
    }
    if (submit) {
      markSubmit(el.form);
      el.form?.requestSubmit();
    }
    return { ok: true, selected, reResolved };
  }
  if (selectOnly) return { ok: true, error: `Ref ${ref} is not a dropdown; use browser_type or browser_click.` };
  input.typeText(el, text);
  if (submit) {
    const form = el.closest('form');
    markSubmit(form);
    if (form) form.requestSubmit();
    else input.pressKey(el, 'Enter');
    return { ok: true, reResolved };
  }
  // Blur so save-on-blur pages commit, then re-read to catch pages that revert the value.
  input.moveFocus(null);
  await new Promise((resolve) => setTimeout(resolve));
  if (!el.isConnected) return { ok: true, detached: true, reResolved };
  const value = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? el.value : el.textContent ?? '';
  input.moveFocus(el);
  return { ok: true, value, reResolved };
}
export function scrollPage(dx = 0, dy = 600, ref?: string): { reResolved?: true } | null {
  if (ref === undefined) {
    window.scrollBy(dx, dy);
    return {};
  }
  const { el, reResolved } = ((globalThis as any).__sendaFindRef?.(ref) ?? { el: null }) as FoundRef;
  if (!el) return null;
  el.scrollIntoView({ block: 'center' });
  return reResolved ? { reResolved } : {};
}
// Pending uploads live in this isolated world, out of the page's reach: the exact field picked before approval and the bytes so far.
type Upload = { input: HTMLInputElement; parts: Blob[][] };
// The file input a ref stands for: the input itself, or the button/label/area that opens it (label target, aria-controls,
// the one file input inside it, or the one in its form, else in its parent). Remembers it under token for attachFiles.
export function probeFileInput(ref: string, token: string, generation?: string): { error: 'missing' | 'none' | 'ambiguous' | 'disabled' | 'stale' } | { multiple: boolean } {
  if (generation != null && ((globalThis as any).__sendaIssued?.generation ?? '') !== generation) return { error: 'stale' };
  const { el } = ((globalThis as any).__sendaFindRef?.(ref) ?? { el: null }) as FoundRef;
  if (!el) return { error: 'missing' };
  const isFile = (node: Element | null | undefined): node is HTMLInputElement => node instanceof HTMLInputElement && node.type === 'file';
  const byId = (id: string | null) => (id ? document.getElementById(id) : null);
  const inside = el.querySelectorAll('input[type=file]');
  const near = (el.closest('form') ?? el.parentElement)?.querySelectorAll('input[type=file]') ?? [];
  const input = [el, el.localName === 'label' ? byId(el.getAttribute('for')) : null, byId(el.getAttribute('aria-controls')), inside.length === 1 ? inside[0] : null].find(isFile)
    ?? (inside.length === 0 && near.length === 1 ? (near[0] as HTMLInputElement) : undefined);
  if (!input) return { error: inside.length > 1 || near.length > 1 ? 'ambiguous' : 'none' };
  if (input.matches(':disabled')) return { error: 'disabled' };
  ((globalThis as any).__sendaUploads ??= {})[token] = { input, parts: [] } satisfies Upload;
  return { multiple: input.multiple };
}
// Forgets a key target probeKeyTarget kept (when the key press won't happen).
export function dropKeyTarget(marker: string): void {
  delete (globalThis as any).__sendaKeyTargets?.[marker];
}
// Keeps one base64 piece of file number index as a Blob (the browser holds blob data outside the page's memory);
// false (nothing kept) if this document is not the approved site or the upload was dropped.
export function receiveChunk(token: string, origin: string, index: number, data: string): boolean {
  const upload = ((globalThis as any).__sendaUploads ?? {})[token] as Upload | undefined;
  if (self.origin !== origin || origin === 'null' || !upload) return false;
  (upload.parts[index] ??= []).push(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))]));
  return true;
}
// Forgets a pending upload and its bytes (after a failure or abort).
export function dropUpload(token: string): void {
  delete (globalThis as any).__sendaUploads?.[token];
}
// Puts the received files into the field probeFileInput picked and fires input + change, like a user pick. Never submits.
export function attachFiles(
  token: string,
  origin: string,
  files: Array<{ name: string; type: string; lastModified: number }>,
  commitBy = Infinity,
): { accepted: string[] } | { error: 'ORIGIN_CHANGED' | 'missing' | 'rejected' | 'late' } {
  const uploads = (globalThis as any).__sendaUploads as Record<string, Upload> | undefined;
  const upload = uploads?.[token];
  delete uploads?.[token];
  if (self.origin !== origin || origin === 'null') return { error: 'ORIGIN_CHANGED' };
  const input = upload?.input;
  if (!input?.isConnected || input.type !== 'file' || input.matches(':disabled') || (files.length > 1 && !input.multiple)) return { error: 'missing' };
  const transfer = new DataTransfer();
  files.forEach((file, i) => transfer.items.add(new File(upload!.parts[i] ?? [], file.name, { type: file.type, lastModified: file.lastModified })));
  // Checked right before the field changes: past commitBy the background has given up and told the caller it failed.
  if (Date.now() > commitBy) return { error: 'late' };
  input.files = transfer.files;
  // Read back before the events: pages that upload on change often clear the field right away.
  const accepted = [...(input.files ?? [])].map((file) => file.name);
  if (accepted.length !== files.length) return { error: 'rejected' };
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  return { accepted };
}
