import { z } from 'zod';
import { AdapterSummary } from '@senda/adapter-schema';

export const PROTOCOL_VERSION = 1;
export const EXTENSION_ID = 'cmcjkfkendenhffongjoefpiookiocpe';
// v0.1.0 unpacked installs kept the old dev ID.
export const EXTENSION_IDS = [EXTENSION_ID, 'ljggnmhahelgodcecefjnfijlgomcoce'];
export const DEFAULT_PORT = 18765;
export const CLOSE_INVALID_TOKEN = 4001;
export enum ErrorCode {
  NOT_CONNECTED = 'NOT_CONNECTED',
  REF_NOT_FOUND = 'REF_NOT_FOUND',
  DENIED_BY_USER = 'DENIED_BY_USER',
  DOMAIN_BLOCKED = 'DOMAIN_BLOCKED',
  TIMEOUT = 'TIMEOUT',
  TAB_GONE = 'TAB_GONE',
  ORIGIN_CHANGED = 'ORIGIN_CHANGED',
  WINDOW_HIDDEN = 'WINDOW_HIDDEN',
  PAGE_DIALOG = 'PAGE_DIALOG',
  UNSUPPORTED_IN_BROWSER = 'UNSUPPORTED_IN_BROWSER',
  ADAPTER_NOT_FOUND = 'ADAPTER_NOT_FOUND',
  ADAPTER_BROKEN = 'ADAPTER_BROKEN',
  ADAPTER_NEEDS_LOGIN = 'ADAPTER_NEEDS_LOGIN',
  READ_ONLY = 'READ_ONLY',
  INVALID_PARAMS = 'INVALID_PARAMS',
  INTERNAL = 'INTERNAL',
}
export type Request = { id: string; method: string; params: unknown };
export type Response = {
  id: string;
  result?: unknown;
  error?: { code: ErrorCode; message: string; data?: unknown };
  // Set by the server: which browser answered and how many are connected.
  browser?: { id: string; name: string; connected: number };
};
export type Event = {
  event: 'hello' | 'peer_hello' | 'tab_closed' | 'approval_pending' | 'adapters_changed' | 'ping' | 'settings';
  data?: unknown;
};
export const Hello = z.object({
  token: z.string(),
  extensionVersion: z.string(),
  protocolVersion: z.number(),
  engineVersion: z.number(),
  browser: z.string(),
  capabilities: z.array(z.string()),
  adapters: z.array(AdapterSummary),
  // Optional so older extensions still connect.
  instanceId: z.string().optional(),
  name: z.string().optional(),
  autoUpdate: z.boolean().optional(),
});
// Sent by the extension when its settings change.
export const SettingsEvent = z.object({ autoUpdate: z.boolean() });
// version/build are optional so servers older than 0.2.0 still join as peers.
export const PeerHello = z.object({ token: z.string(), version: z.string().optional(), build: z.number().optional() });
// Compares x.y.z versions; anything after the numbers is ignored.
export function compareVersions(a: string, b: string) {
  const parts = (value: string) => value.split('.').map((part) => parseInt(part, 10) || 0);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}
export type ServerStamp = { version: string; build: number };
// A higher version wins; with equal versions the later build (time stamped at build) wins.
export const isNewerServer = (a: ServerStamp, b: ServerStamp) =>
  compareVersions(a.version, b.version) > 0 || (compareVersions(a.version, b.version) === 0 && a.build > b.build);
const tabId = z.number().optional();
export const methods = {
  navigate: z.object({ url: z.string().url(), tabId }).strict(),
  snapshot: z.object({ ref: z.string().optional(), tabId }).strict(),
  click: z.object({ ref: z.string(), tabId, dialog: z.literal('accept').optional() }).strict(),
  press_key: z.object({ key: z.enum(['Tab','Shift+Tab','Escape','Enter','Space','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home','End']), ref: z.string().optional(), tabId, dialog: z.literal('accept').optional() }).strict(),
  type: z.object({ ref: z.string(), text: z.string(), submit: z.boolean().optional(), tabId }).strict(),
  select: z.object({ ref: z.string(), value: z.union([z.string(), z.array(z.string()).min(1)]), tabId }).strict(),
  scroll: z
    .object({ dx: z.number().optional(), dy: z.number().optional(), ref: z.string().optional(), tabId })
    .strict(),
  screenshot: z.object({ ref: z.string().optional(), fullPage: z.boolean().optional(), tabId }).strict(),
  files: z.object({}).strict(),
  upload: z.object({ ref: z.string(), fileIds: z.array(z.string()).min(1), tabId }).strict(),
  back: z.object({ tabId }).strict(),
  forward: z.object({ tabId }).strict(),
  tabs: z
    .object({ action: z.enum(['list', 'new', 'select', 'close']), tabId, url: z.string().url().optional() })
    .strict(),
  'adapter.list': z.object({}).strict(),
  'adapter.install': z.object({ recipe: z.unknown().optional(), url: z.string().url().optional() }).strict(),
  'adapter.draft': z.object({ recipe: z.unknown() }).strict(),
  'adapter.test': z
    .object({ id: z.string(), tool: z.string(), args: z.record(z.string(), z.unknown()).optional() })
    .strict(),
  'adapter.submit': z.object({ id: z.string() }).strict(),
  'adapter.disable': z.object({ id: z.string() }).strict(),
  'adapter.remove': z.object({ id: z.string() }).strict(),
  'adapter.run': z
    .object({ adapter: z.string(), tool: z.string(), args: z.record(z.string(), z.unknown()).optional() })
    .strict(),
} as const;
export const adapterMethods = methods;
export const AdaptersChanged = z.array(AdapterSummary);
