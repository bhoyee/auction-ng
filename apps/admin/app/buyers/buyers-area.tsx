'use client';
import { useEffect, useMemo, useState } from 'react';
import { createBuyersAdminClient } from '@auction-ng/api-client/buyers-admin';
import { createLotSetupClient } from '@auction-ng/api-client/lot-setup';
import { Toast } from '@auction-ng/ui/web/toast';
import { RiskAccountSheet } from '../fraud-risk';
import { BuyersList } from './buyers-list';

/** Buyers (2026-12-01): /buyers, with ?q= for a search to start from. */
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
  const setup = useMemo(
    () => createLotSetupClient(apiUrl, credentials),
    [apiUrl, credentials],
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
  useEffect(() => {
    void setup
      .options()
      .then((o) => setLocations(o.locations))
      .catch(() => undefined);
  }, [setup]);
  useEffect(() => {
    // A buyer picked from the staff search opens the list filtered.
    const sync = () => {
      if (!window.location.pathname.startsWith('/buyers')) return;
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
      <BuyersList
        key={version}
        refresh={refresh}
        client={client}
        locations={locations}
        online={online}
        canExport={permissions.includes('buyers.export')}
        initialSearch={search.slice(0, 120)}
        onOpenRisk={canRisk ? setRisk : undefined}
      />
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
