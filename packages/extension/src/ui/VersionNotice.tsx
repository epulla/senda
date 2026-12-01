import { serverVersionItem, statusItem } from '@/src/bg/state';
import { outdatedSide } from '@/src/core/version';
import { useText } from '@/src/ui/i18n';
import { useItem } from '@/src/ui/useItem';

export function VersionNotice() {
  const t = useText().update;
  const [status] = useItem(statusItem);
  const [server] = useItem(serverVersionItem);
  const side = status === 'connected' ? outdatedSide(server, browser.runtime.getManifest().version) : undefined;
  if (!side) return null;
  return (
    <p role="status" className="card card-warn space-y-1 !p-2 text-xs">
      {side === 'extension' ? (
        t.extension
      ) : (
        <>
          {t.server}{' '}
          <a href="https://github.com/epulla/senda/releases/latest" target="_blank" rel="noreferrer" className="font-semibold">
            {t.download}
          </a>
          <span className="block text-muted">{t.claude}</span>
        </>
      )}
    </p>
  );
}
