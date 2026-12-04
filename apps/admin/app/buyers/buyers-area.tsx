'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { buyerDetailTabs, type BuyerDetailTab } from '@auction-ng/shared';
import { createBuyersAdminClient } from '@auction-ng/api-client/buyers-admin';
import { createLedgerExplorerClient } from '@auction-ng/api-client/ledger-explorer';
import { createStaffAdminClient } from '@auction-ng/api-client/staff-admin';
import { createEmailGroupsClient } from '@auction-ng/api-client/email-groups';
import { createLotSetupClient } from '@auction-ng/api-client/lot-setup';
import { Toast } from '@auction-ng/ui/web/toast';
import { RiskAccountSheet } from '../fraud-risk';
import { BuyersList } from './buyers-list';
import { BuyerPage } from './buyer-page';
import { EmailGroupPage, GroupEmailReport } from './email-group';

type Route =
  | { kind: 'list' }
  | { kind: 'buyer'; id: string; tab: BuyerDetailTab }
  | { kind: 'group'; id?: string; draft?: string };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function buyersRoute(pathname: string): Route {
  const [, , id, tab] = pathname.split('/');
  // Email a group (2026-12-01): /buyers/email-group and /buyers/email-group/:id.
  if (id === 'email-group') {
    if (tab && uuid.test(tab)) return { kind: 'group', id: tab };
    const draft = new URLSearchParams(window.location.search).get('draft');
    return { kind: 'group', ...(draft && uuid.test(draft) ? { draft } : {}) };
  }
  if (!id || !uuid.test(id)) return { kind: 'list' };
  const known = buyerDetailTabs.find((t) => t === tab);
  return { kind: 'buyer', id, tab: known ?? 'overview' };
}

/**
 * Buyers (2026-12-01): /buyers (with ?q= for a search to start from),
 * /buyers/:id and /buyers/:id/:tab, keeping the staff workspace mounted.
 */
export function BuyersArea({
  apiUrl,
  accessToken,
  deviceId,
  online,
  permissions,
}: {
  apiUrl: string;
  accessToken: string;
  deviceId: string;
  online: boolean;
  permissions: readonly string[];
}) {
  const credentials = useMemo(
    () => ({ accessToken, deviceId }),
    [accessToken, deviceId],
  );
  const client = useMemo(
    () => createBuyersAdminClient(apiUrl, credentials),
    [apiUrl, credentials],
  );
  const staff = useMemo(
    () => createStaffAdminClient(apiUrl, credentials),
    [apiUrl, credentials],
  );
  const ledger = useMemo(
    () => createLedgerExplorerClient(apiUrl, credentials),
    [apiUrl, credentials],
  );
  const groups = useMemo(
    () => createEmailGroupsClient(apiUrl, credentials),
    [apiUrl, credentials],
  );
  const setup = useMemo(
    () => createLotSetupClient(apiUrl, credentials),
    [apiUrl, credentials],
  );
  const [categories, setCategories] = useState<{ id: string; name: string }[]>(
    [],
  );
  const [locations, setLocations] = useState<{ id: string; name: string }[]>(
    [],
  );
  const [search, setSearch] = useState(
    () => new URLSearchParams(window.location.search).get('q') ?? '',
  );
  const [version, setVersion] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [risk, setRisk] = useState<string>();
  const [notice, setNotice] = useState('');
  const [route, setRoute] = useState<Route>(() =>
    buyersRoute(window.location.pathname),
  );
  const go = useCallback((path: string) => {
    history.pushState(null, '', path);
    setRoute(buyersRoute(new URL(path, window.location.origin).pathname));
    window.scrollTo({ top: 0 });
  }, []);
  useEffect(() => {
    void setup
      .options()
      .then((o) => {
        setLocations(o.locations);
        setCategories(o.categories.map((c) => ({ id: c.id, name: c.path })));
      })
      .catch(() => undefined);
  }, [setup]);
  useEffect(() => {
    // A buyer picked from the staff search opens the list filtered.
    const sync = () => {
      if (!window.location.pathname.startsWith('/buyers')) return;
      setRoute(buyersRoute(window.location.pathname));
      setSearch(new URLSearchParams(window.location.search).get('q') ?? '');
      setVersion((v) => v + 1);
    };
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);
  const canRisk = permissions.includes('risk.read');
  return (
    <>
      {notice && (
        <Toast tone="success" onClose={() => setNotice('')}>
          {notice}
        </Toast>
      )}
      {route.kind === 'group' ? (
        route.id ? (
          <GroupEmailReport
            key={route.id}
            id={route.id}
            client={groups}
            online={online}
            go={go}
            onNotice={setNotice}
          />
        ) : (
          <EmailGroupPage
            key={route.draft ?? 'new'}
            client={groups}
            buyers={client}
            canSaveTemplate={permissions.includes('email.templates')}
            hubs={locations}
            categories={categories}
            online={online}
            draftId={route.draft}
            go={go}
            onNotice={setNotice}
          />
        )
      ) : route.kind === 'buyer' ? (
        <BuyerPage
          key={route.id + refresh}
          id={route.id}
          tab={route.tab}
          client={client}
          staff={staff}
          ledger={ledger}
          permissions={permissions}
          online={online}
          go={go}
          onOpenRisk={canRisk ? () => setRisk(route.id) : undefined}
          onNotice={setNotice}
        />
      ) : (
        <BuyersList
          key={version}
          refresh={refresh}
          client={client}
          locations={locations}
          online={online}
          canExport={permissions.includes('buyers.export')}
          onEmailGroup={
            permissions.includes('buyers.email_group')
              ? () => go('/buyers/email-group')
              : undefined
          }
          initialSearch={search.slice(0, 120)}
          onOpen={(id) => go('/buyers/' + id)}
        />
      )}
      {canRisk && (
        <RiskAccountSheet
          userId={risk}
          credentials={{ apiUrl, accessToken, deviceId }}
          online={online}
          canManage={permissions.includes('risk.manage')}
          canBuyers={permissions.includes('buyers.manage')}
          onClose={() => setRisk(undefined)}
          onDone={(message) => {
            setNotice(message);
            setRefresh((v) => v + 1);
          }}
        />
      )}
    </>
  );
}
