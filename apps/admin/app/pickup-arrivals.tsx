'use client';
import { SupplierLabelTag } from '@auction-ng/ui/web/supplier-label';
import { useEffect, useRef, useState } from 'react';
import { createPickupVisitClient } from '@auction-ng/api-client/pickup-visits';
import type { PickupDeskCounts } from '@auction-ng/shared/pickup-visit-schemas';
import { ApiError } from '@auction-ng/api-client/auth';
import type {
  PickupVisit,
  PickupVisitItems,
  CollectionInput,
} from '@auction-ng/shared/pickup-visit-schemas';
import { PickupDeskPanel } from '@auction-ng/ui/web/pickup-visit';
import { Button } from '@auction-ng/ui/web/button';
import { Input } from '@auction-ng/ui/web/input';
import { Toast } from '@auction-ng/ui/web/toast';
import { Dialog } from '@auction-ng/ui/web/dialog';
import { MoreHorizontal } from '@auction-ng/ui/web/icons';
import { CollectionHistory } from './collection-history';
import { StaffPickupStorage } from './pickup-storage';
import { PickupPrepare } from './pickup-prepare';
import { PickupAppLink } from '@auction-ng/ui/admin/pickup-app-link';
import {
  WalletNotice,
  WalletPagination,
} from '@auction-ng/ui/web/wallet-workspace';
const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';
type Item = PickupVisitItems['items'][number];
export function PickupArrivals(props: {
  accessToken: string;
  deviceId: string;
  online: boolean;
  arrival?: PickupVisit;
  canAdjustStorage?: boolean;
  canConfigureStorage?: boolean;
}) {
  const [tab, setTab] = useState<'prepare' | 'desk' | 'collected' | 'storage'>(
    props.arrival ? 'desk' : 'prepare',
  );
  const [waiting, setWaiting] = useState<number>();
  // Counts beside every tab, so staff see the figures at a glance
  // (2026-12-01). Refreshed every 30 seconds and on staff updates.
  const [counts, setCounts] = useState<PickupDeskCounts>();
  useEffect(() => {
    let active = true;
    const read = () => {
      if (document.hidden || !navigator.onLine) return;
      createPickupVisitClient(apiUrl, {
        accessToken: props.accessToken,
        deviceId: props.deviceId,
      })
        .deskCounts()
        .then((value) => active && setCounts(value))
        .catch(() => {
          // Keep the last counts; the lists show their own errors.
        });
    };
    read();
    const timer = setInterval(read, 30_000);
    for (const e of ['giddydeal:staff-refresh', 'focus', 'online'])
      window.addEventListener(e, read);
    return () => {
      active = false;
      clearInterval(timer);
      for (const e of ['giddydeal:staff-refresh', 'focus', 'online'])
        window.removeEventListener(e, read);
    };
  }, [props.accessToken, props.deviceId]);
  useEffect(() => {
    if (props.arrival) setTab('desk');
  }, [props.arrival]);
  const tabCount = {
    prepare: waiting,
    desk: counts?.queue,
    storage: counts?.awaitingCollection,
    collected: counts?.collectedToday,
  } as const;
  const countLabel = {
    prepare: 'waiting',
    desk: 'buyers waiting',
    storage: 'awaiting collection',
    collected: 'collected today',
  } as const;
  const tabs = [
    ['prepare', 'Prepare items'],
    ['desk', 'Pickup queue'],
    ['storage', 'Deadlines & storage'],
    ['collected', 'Collected items'],
  ] as const;
  return (
    <>
      <PickupAppLink />
      <div
        className="lv-staff-tabs lv-pickup-tabs"
        role="group"
        aria-label="Pickup desk views"
      >
        {tabs.map(([id, label]) => (
          <button
            key={id}
            type="button"
            aria-pressed={tab === id}
            onClick={() => setTab(id)}
          >
            {label}
            {tabCount[id] !== undefined && (
              <span
                className="lv-pickup-tab-count"
                title={`${tabCount[id]} ${countLabel[id]}`}
              >
                <span className="sr-only">, </span>
                {tabCount[id]}
                <span className="sr-only"> {countLabel[id]}</span>
              </span>
            )}
          </button>
        ))}
      </div>
      <div hidden={tab !== 'prepare'}>
        <PickupPrepare
          accessToken={props.accessToken}
          deviceId={props.deviceId}
          canConfigure={!!props.canConfigureStorage}
          onCount={setWaiting}
        />
      </div>
      {tab === 'storage' && (
        <StaffPickupStorage
          accessToken={props.accessToken}
          deviceId={props.deviceId}
          canAdjust={!!props.canAdjustStorage}
          canConfigure={!!props.canConfigureStorage}
        />
      )}
      <div hidden={tab !== 'desk'}>
        <ActivePickupDesk {...props} />
      </div>
      {tab === 'collected' && (
        <CollectionHistory
          accessToken={props.accessToken}
          deviceId={props.deviceId}
        />
      )}
    </>
  );
}
export function ActivePickupDesk({
  accessToken,
  deviceId,
  online,
  arrival,
  onQueueCount,
}: {
  accessToken: string;
  deviceId: string;
  online: boolean;
  arrival?: PickupVisit;
  /** Buyers waiting on the first queue page (the header summary). */
  onQueueCount?: (count: number, more: boolean) => void;
}) {
  const client = () =>
    createPickupVisitClient(apiUrl, { accessToken, deviceId });
  const [pages, setPages] = useState<(string | undefined)[]>([undefined]),
    [queue, setQueue] = useState<{
      items: PickupVisit[];
      nextCursor: string | null;
    }>(),
    [queueError, setQueueError] = useState(''),
    [version, setVersion] = useState(0),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [message, setMessage] = useState('');
  const [visitId, setVisitId] = useState<string>(),
    [itemPages, setItemPages] = useState<(string | undefined)[]>([undefined]),
    [details, setDetails] = useState<PickupVisitItems>(),
    [itemsError, setItemsError] = useState(''),
    [selected, setSelected] = useState<Record<string, Item>>({}),
    [keepOpen, setKeepOpen] = useState(false),
    [confirmation, setConfirmation] = useState<CollectionInput>(),
    [confirmOpen, setConfirmOpen] = useState(false),
    [attempted, setAttempted] = useState(false),
    [cancelOpen, setCancelOpen] = useState(false),
    [moreOpen, setMoreOpen] = useState(false),
    [reason, setReason] = useState('');
  const cursor = pages.at(-1),
    itemCursor = itemPages.at(-1),
    active = useRef(visitId);
  active.current = visitId;
  useEffect(() => setQueue(undefined), [cursor]);
  useEffect(() => {
    let alive = true,
      running = false;
    const read = async () => {
      if (running || document.hidden) return;
      if (!navigator.onLine) {
        if (alive) setQueueError('Queue is offline. Reconnect and retry.');
        return;
      }
      running = true;
      try {
        const value = await createPickupVisitClient(apiUrl, {
          accessToken,
          deviceId,
        }).queue({ limit: 10, cursor });
        if (alive) {
          setQueue(value);
          setQueueError('');
          if (!cursor) onQueueCount?.(value.items.length, !!value.nextCursor);
        }
      } catch {
        if (alive)
          setQueueError(
            'Pickup queue could not be refreshed. Check your connection and retry.',
          );
      } finally {
        running = false;
      }
    };
    void read();
    const timer = setInterval(() => void read(), 15000);
    window.addEventListener('focus', read);
    window.addEventListener('online', read);
    return () => {
      alive = false;
      clearInterval(timer);
      window.removeEventListener('focus', read);
      window.removeEventListener('online', read);
    };
  }, [accessToken, deviceId, cursor, version]);
  useEffect(() => setDetails(undefined), [visitId, itemCursor]);
  useEffect(() => {
    if (!visitId) return;
    let alive = true,
      running = false;
    const read = async () => {
      if (running || document.hidden) return;
      if (!navigator.onLine) {
        if (alive)
          setItemsError(
            'Item checklist is offline. Reconnect before confirming collection.',
          );
        return;
      }
      running = true;
      try {
        const value = await createPickupVisitClient(apiUrl, {
          accessToken,
          deviceId,
        }).items(visitId, { limit: 10, cursor: itemCursor });
        if (alive) {
          setDetails(value);
          setItemsError('');
        }
      } catch {
        if (alive)
          setItemsError(
            'Pickup items could not be refreshed. Retry before confirming collection.',
          );
      } finally {
        running = false;
      }
    };
    void read();
    const timer = setInterval(() => void read(), 15000);
    window.addEventListener('focus', read);
    window.addEventListener('online', read);
    return () => {
      alive = false;
      clearInterval(timer);
      window.removeEventListener('focus', read);
      window.removeEventListener('online', read);
    };
  }, [accessToken, deviceId, visitId, itemCursor, version]);
  const open = (id: string) => {
    setVisitId(id);
    setItemPages([undefined]);
    setSelected({});
    setKeepOpen(false);
    setError('');
    setMessage('');
  };
  useEffect(() => {
    if (!arrival) return;
    setVisitId(arrival.id);
    setItemPages([undefined]);
    setSelected({});
    setKeepOpen(false);
    setError('');
    setMessage(
      arrival.status === 'waiting'
        ? 'Buyer checked in. Verify the items below before handover.'
        : 'This pass belongs to a finished visit. It has not created another arrival.',
    );
    setVersion((value) => value + 1);
  }, [arrival]);
  const select = (item: Item, checked: boolean) => {
    setSelected((current) => {
      const next = { ...current };
      if (checked) {
        if (Object.keys(current).length >= 50 && !current[item.id]) {
          setError(
            'Confirm up to 50 items at a time, then continue this visit.',
          );
          return current;
        }
        next[item.id] = item;
      } else delete next[item.id];
      return next;
    });
  };
  const collect = async () => {
    if (!visitId || !confirmation || busy || !online) return;
    setBusy(true);
    setAttempted(true);
    setError('');
    try {
      const receipt = await client().collect(visitId, confirmation);
      setConfirmOpen(false);
      setConfirmation(undefined);
      setAttempted(false);
      setSelected({});
      const buyer = details?.visit.buyerName;
      setMessage(
        `${receipt.lineIds.length} item${receipt.lineIds.length === 1 ? '' : 's'} handed to ${buyer ?? 'the buyer'}.${receipt.finishVisit ? ' Visit completed; any remaining items stay awaiting pickup.' : ' Continue with the remaining items.'}`,
      );
      if (receipt.finishVisit) setVisitId(undefined);
      setVersion((v) => v + 1);
    } catch (cause) {
      if (
        cause instanceof ApiError &&
        [400, 403, 404, 409].includes(cause.status)
      ) {
        setConfirmOpen(false);
        setConfirmation(undefined);
        setAttempted(false);
        setSelected({});
        setError(
          'Collection could not be accepted. The items or visit may have changed. Refresh and review the checklist.',
        );
        setVersion((v) => v + 1);
      } else
        setError(
          'Collection could not be confirmed. Check your connection and retry this same confirmation. Do not hand over additional items until confirmed.',
        );
    } finally {
      setBusy(false);
    }
  };
  const cancel = async () => {
    if (!visitId || busy || !online) return;
    setBusy(true);
    setError('');
    try {
      await client().cancel(visitId, reason);
      setCancelOpen(false);
      setVisitId(undefined);
      setReason('');
      setMessage('Visit cancelled. No items were marked collected.');
      setVersion((v) => v + 1);
    } catch {
      setError('Visit cancellation could not be confirmed. Refresh and retry.');
    } finally {
      setBusy(false);
    }
  };
  const count = Object.keys(selected).length;
  return (
    <div>
      {message && !visitId && (
        <Toast tone="success" emphasis onClose={() => setMessage('')}>
          {message}
        </Toast>
      )}
      {error && !visitId && !confirmOpen && !cancelOpen && (
        <Toast tone="error" emphasis onClose={() => setError('')}>
          {error}
        </Toast>
      )}
      <PickupDeskPanel title="Pickup queue">
        {queueError && (
          <WalletNotice onRetry={() => setVersion((v) => v + 1)}>
            {queueError}
          </WalletNotice>
        )}
        {!queue ? (
          !queueError && <p role="status">Loading queue…</p>
        ) : queue.items.length ? (
          queue.items.map((visit) => {
            const minutes = Math.max(
              0,
              Math.floor((Date.now() - Date.parse(visit.createdAt)) / 60_000),
            );
            return (
              // The whole card opens the visit (2026-11-29).
              <button
                key={visit.id}
                type="button"
                className="agn-visit-queue-card"
                data-long-wait={minutes >= 15 || undefined}
                data-open={visit.id === visitId || undefined}
                disabled={busy || !!confirmation || !online}
                onClick={() => open(visit.id)}
              >
                <span className="agn-visit-queue-copy">
                  <strong>{visit.buyerName}</strong>
                  <small>
                    {visit.location} · arrived{' '}
                    {new Date(visit.createdAt).toLocaleTimeString('en-NG', {
                      timeZone: 'Africa/Lagos',
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </small>
                  <small className="agn-visit-queue-wait">
                    {minutes < 1
                      ? 'Just arrived'
                      : `Waiting ${minutes} min${minutes === 1 ? '' : 's'}`}
                  </small>
                </span>
                <span className="agn-visit-queue-open">Open</span>
              </button>
            );
          })
        ) : (
          <p>No buyers are waiting on this page.</p>
        )}
        <WalletPagination
          page={pages.length}
          size={10}
          hasNext={!!queue?.nextCursor}
          onPrevious={() =>
            setPages((p) => (p.length > 1 ? p.slice(0, -1) : p))
          }
          onNext={() => {
            if (queue?.nextCursor)
              setPages((p) => [...p, queue.nextCursor ?? undefined]);
          }}
        />
      </PickupDeskPanel>
      {/* The checklist opens as a full-screen sheet on phones (2026-11-29):
          it used to appear below the queue, out of sight. */}
      <Dialog
        open={!!visitId}
        title={details?.visit.buyerName ?? 'Collection checklist'}
        presentation="sheet"
        className="lv-visit-sheet"
        onClose={() => {
          if (!busy && !confirmation) setVisitId(undefined);
        }}
      >
        <div className="agn-visit-sheet-body">
          {message && (
            <Toast tone="success" emphasis onClose={() => setMessage('')}>
              {message}
            </Toast>
          )}
          {error && !confirmOpen && !cancelOpen && (
            <Toast tone="error" emphasis onClose={() => setError('')}>
              {error}
            </Toast>
          )}
          {details && (
            <p className="agn-visit-sheet-meta">
              {details.visit.location} ·{' '}
              {details.visit.status === 'waiting'
                ? 'Checked in'
                : details.visit.status === 'completed'
                  ? 'Visit completed'
                  : 'Visit cancelled'}
              {count > 0 && ` · ${count} selected`}
            </p>
          )}
          {itemsError && (
            <WalletNotice onRetry={() => setVersion((v) => v + 1)}>
              {itemsError}
            </WalletNotice>
          )}
          {!details ? (
            !itemsError && <p role="status">Loading paid pickup items…</p>
          ) : (
            <>
              {details.visit.status === 'waiting' ? (
                <>
                  {/* Typing item IDs on a phone was slower than ticking; label
                      scanning returns with GiddyDeal labels (2026-11-30). */}
                  <p className="agn-visit-sheet-hint">
                    Tick only the items you hand over. Anything not ticked stays
                    awaiting pickup.
                  </p>
                  <ul className="agn-visit-items">
                    {details.items.map((item) => (
                      <li key={item.id}>
                        <label>
                          <input
                            type="checkbox"
                            aria-label={`Collect ${item.itemNumber}`}
                            checked={!!selected[item.id]}
                            disabled={
                              busy || !!confirmation || !!itemsError || !online
                            }
                            onChange={(e) => select(item, e.target.checked)}
                          />
                          <span>
                            <strong>{item.title}</strong>
                            <small>
                              Item {item.itemNumber}{' '}
                              <SupplierLabelTag label={item.supplierLabel} /> ·
                              Order {item.invoiceNumber}
                            </small>
                          </span>
                        </label>
                      </li>
                    ))}
                  </ul>
                  {!details.items.length && (
                    <p>
                      No uncollected items on this page. Check the previous page
                      or cancel an abandoned visit.
                    </p>
                  )}
                  {(itemPages.length > 1 || !!details.nextCursor) && (
                    <WalletPagination
                      page={itemPages.length}
                      size={10}
                      hasNext={!!details.nextCursor}
                      onPrevious={() => {
                        if (!confirmation)
                          setItemPages((p) =>
                            p.length > 1 ? p.slice(0, -1) : p,
                          );
                      }}
                      onNext={() => {
                        if (!confirmation && details.nextCursor)
                          setItemPages((p) => [
                            ...p,
                            details.nextCursor ?? undefined,
                          ]);
                      }}
                    />
                  )}
                  <label className="agn-consent">
                    <input
                      type="checkbox"
                      checked={keepOpen}
                      disabled={busy || !!confirmation || !online}
                      onChange={(e) => setKeepOpen(e.target.checked)}
                    />
                    Keep this visit open for more items after this handover
                  </label>
                </>
              ) : (
                <p>
                  This visit is finished. Uncollected items remain available for
                  another visit.
                </p>
              )}
            </>
          )}
        </div>
        <div className="agn-visit-sheet-footer">
          <Button
            size="large"
            disabled={
              busy ||
              !online ||
              (!confirmation &&
                (!count || !!itemsError || details?.visit.status !== 'waiting'))
            }
            onClick={() => {
              if (!confirmation) {
                setConfirmation({
                  idempotencyKey: crypto.randomUUID(),
                  lineIds: Object.keys(selected).sort(),
                  finishVisit: !keepOpen,
                });
                setAttempted(false);
              }
              setError('');
              setConfirmOpen(true);
            }}
          >
            {confirmation
              ? 'Retry collection confirmation'
              : count
                ? `Confirm collection (${count})`
                : 'Tick the items to hand over'}
          </Button>
          <div className="agn-visit-sheet-more">
            <button
              type="button"
              aria-label="More visit actions"
              aria-expanded={moreOpen}
              disabled={
                busy ||
                !online ||
                !!confirmation ||
                details?.visit.status !== 'waiting'
              }
              onClick={() => setMoreOpen((value) => !value)}
            >
              <MoreHorizontal size={20} aria-hidden="true" />
            </button>
            {moreOpen && (
              <div role="menu" className="agn-visit-sheet-menu">
                <button
                  type="button"
                  role="menuitem"
                  data-danger
                  onClick={() => {
                    setMoreOpen(false);
                    setReason('');
                    setError('');
                    setCancelOpen(true);
                  }}
                >
                  Cancel abandoned visit
                </button>
              </div>
            )}
          </div>
        </div>
      </Dialog>
      <Dialog
        open={confirmOpen}
        title="Confirm item handover"
        onClose={() => {
          if (!busy) {
            setConfirmOpen(false);
            if (!attempted) setConfirmation(undefined);
          }
        }}
      >
        {error && (
          <Toast tone="error" emphasis onClose={() => setError('')}>
            {error}
          </Toast>
        )}
        <p>
          Confirm these <strong>{confirmation?.lineIds.length} items</strong>{' '}
          have been handed to the correct buyer. This records collection and{' '}
          {confirmation?.finishVisit
            ? 'completes the visit.'
            : 'keeps the visit open.'}
        </p>
        <ul>
          {confirmation?.lineIds.map((id) => (
            <li key={id}>
              {selected[id]?.itemNumber}{' '}
              <SupplierLabelTag label={selected[id]?.supplierLabel} compact /> —{' '}
              {selected[id]?.title}
            </li>
          ))}
        </ul>
        <Button busy={busy} disabled={!online} onClick={() => void collect()}>
          {attempted ? 'Retry same confirmation' : 'Confirm handover'}
        </Button>
      </Dialog>
      <Dialog
        open={cancelOpen}
        title="Cancel abandoned visit"
        onClose={() => {
          if (!busy) setCancelOpen(false);
        }}
      >
        {error && (
          <Toast tone="error" emphasis onClose={() => setError('')}>
            {error}
          </Toast>
        )}
        <p>
          This removes the visit from the queue without marking any additional
          items collected.
        </p>
        <Input
          label="Reason for cancellation"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          maxLength={300}
        />
        <Button
          variant="danger"
          busy={busy}
          disabled={!online || reason.trim().length < 5}
          onClick={() => void cancel()}
        >
          Cancel visit
        </Button>
      </Dialog>
    </div>
  );
}
