'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { LotSetupOptions } from '@auction-ng/shared';
import { createBatchesClient } from '@auction-ng/api-client/batches';
import { createLotSetupClient } from '@auction-ng/api-client/lot-setup';
import { createLotsClient } from '@auction-ng/api-client/lots';
import { BatchesList } from './batches-list';
import { BatchForm } from './batch-form';
import { BatchPanel } from './batch-panel';

type Route =
  | { kind: 'list' }
  | { kind: 'detail'; id: string }
  | { kind: 'new' }
  | { kind: 'edit'; id: string };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function batchesRoute(pathname: string): Route {
  const [, , id, mode] = pathname.split('/');
  if (id === 'new') return { kind: 'new' };
  if (id && uuid.test(id))
    return mode === 'edit' ? { kind: 'edit', id } : { kind: 'detail', id };
  return { kind: 'list' };
}

/** Opens another staff page (Lots, Lot setup) without reloading. */
export function openStaffPage(section: string, path: string) {
  history.pushState(null, '', path);
  window.dispatchEvent(
    new CustomEvent('giddydeal:open-section', { detail: section }),
  );
  window.dispatchEvent(new PopStateEvent('popstate'));
}

/**
 * Inventory batches (T15e): /batches, /batches/new, /batches/:id and
 * /batches/:id/edit, keeping the staff workspace mounted (history API).
 * The batch table and each batch are separate pages (owner request
 * 2026-12-28); the table stays mounted but hidden behind a batch page, so
 * Back returns to the same tab, filters, page and scroll position.
 */
export function BatchesArea({
  apiUrl,
  accessToken,
  deviceId,
  online,
  permissions,
  onSuppliers,
}: {
  apiUrl: string;
  accessToken: string;
  deviceId: string;
  online: boolean;
  permissions: readonly string[];
  onSuppliers: () => void;
}) {
  const credentials = useMemo(
    () => ({ accessToken, deviceId }),
    [accessToken, deviceId],
  );
  const client = useMemo(
    () => createBatchesClient(apiUrl, credentials),
    [apiUrl, credentials],
  );
  const lots = useMemo(
    () => createLotsClient(apiUrl, credentials),
    [apiUrl, credentials],
  );
  const setup = useMemo(
    () => createLotSetupClient(apiUrl, credentials),
    [apiUrl, credentials],
  );
  const [options, setOptions] = useState<LotSetupOptions>();
  useEffect(() => {
    void setup
      .options()
      .then(setOptions)
      .catch(() => undefined);
  }, [setup]);
  const [route, setRoute] = useState<Route>(() =>
    batchesRoute(window.location.pathname),
  );
  useEffect(() => {
    const sync = () => {
      if (window.location.pathname.startsWith('/batches'))
        setRoute(batchesRoute(window.location.pathname));
    };
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);
  // Where the table was scrolled to, and whether the batch page was opened
  // from it (then Back is the browser's own back step).
  const listScroll = useRef(0);
  const fromList = useRef(false);
  const [listShown, setListShown] = useState(route.kind === 'list');
  const [listVersion, setListVersion] = useState(0);
  const go = useCallback((path: string, top = true) => {
    const next = batchesRoute(new URL(path, window.location.origin).pathname);
    const current = batchesRoute(window.location.pathname);
    if (current.kind === 'list') listScroll.current = window.scrollY;
    fromList.current = current.kind === 'list' && next.kind === 'detail';
    history.pushState(null, '', path);
    setRoute(next);
    if (top) window.scrollTo({ top: 0 });
  }, []);
  const back = useCallback(() => {
    if (fromList.current) history.back();
    else go('/batches');
  }, [go]);
  useEffect(() => {
    if (route.kind === 'list') {
      setListShown(true);
      const top = listScroll.current;
      requestAnimationFrame(() =>
        window.scrollTo({ top, behavior: 'instant' }),
      );
    } else if (route.kind !== 'detail') listScroll.current = 0;
  }, [route]);
  const list = listShown && (
    <BatchesList
      key={listVersion}
      hidden={route.kind !== 'list'}
      client={client}
      options={options}
      online={online}
      canSeeSuppliers={
        permissions.includes('suppliers.read') ||
        permissions.includes('setup.manage')
      }
      onSuppliers={onSuppliers}
      go={go}
    />
  );
  if (route.kind === 'new' || route.kind === 'edit')
    return (
      <BatchForm
        key={route.kind === 'edit' ? route.id : 'new'}
        id={route.kind === 'edit' ? route.id : null}
        client={client}
        setup={setup}
        online={online}
        canSeeBank={permissions.includes('suppliers.bank')}
        go={go}
      />
    );
  return (
    <>
      {list}
      {route.kind === 'detail' && (
        <BatchPanel
          key={route.id}
          id={route.id}
          client={client}
          lots={permissions.includes('inventory.read') ? lots : undefined}
          online={online}
          go={go}
          onBack={back}
          onDeleted={() => {
            // A deleted or restored batch moves tab: start the table afresh.
            listScroll.current = 0;
            fromList.current = false;
            setListVersion((v) => v + 1);
          }}
        />
      )}
    </>
  );
}
