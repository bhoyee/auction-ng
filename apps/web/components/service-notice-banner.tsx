import { Info, TriangleAlert } from '@auction-ng/ui/web/icons';
import type { ServiceNotice } from '@auction-ng/shared/service-notice';

// Server-rendered: no script. React prints the message as text, never HTML.
export function ServiceNoticeBanner({ notice }: { notice: ServiceNotice }) {
  const Icon = notice.tone === 'warning' ? TriangleAlert : Info;
  return (
    <aside
      role="status"
      aria-label="Service update"
      className={'agn-service-notice is-' + notice.tone}
    >
      <Icon size={18} aria-hidden="true" />
      <p>{notice.message}</p>
    </aside>
  );
}
