import { bidPlacedEmail } from './bid-placed-email';
import {
  BUYER_SECURITY_TEMPLATE,
  buyerSecurityEmail,
} from '../auth/buyer-security-email';
import {
  walletFundedEmail,
  walletFundedMailSchema,
} from '../payments/wallet-funded-email';
import { ContactService } from '../contact/contact-service';
import { invoiceEmail, refundEmail } from '../staff-admin/refund-email';
import { AdminAlertService } from '../alerts/admin-alert-service';
import { flushLotMessages } from '../staff-admin/lot-message-delivery';
import { lotMessageEmail } from '../staff-admin/lot-message-email';
import { storageEmail, storageNoticeRelevant } from '../pickup/storage-email';
import {
  enqueueWatchLaunches,
  watchLaunchStillRelevant,
} from './watch-launches';
import { watchLaunchEmail } from './watch-launch-email';
import {
  StaffActivityService,
  staffEmailMode,
  staffNoticeMessageSchema,
} from '../staff-admin/staff-activity-service';
import { staffActivityEmail } from '../staff-admin/staff-activity-email';
import { staffAccess } from '../auth/staff-access';
import { NativePushService } from '../native-push/native-push-service';
import { z } from 'zod';
import { preBidEmail } from '../prebids/prebid-email';
import { bidCancellationEmail } from '../bids/bid-cancellation-email';
import {
  effectiveAuctionFeeRules,
  fromLedgerKobo,
  staffNotificationPermissions,
  staffNotificationHref,
  type StaffPermission,
} from '@auction-ng/shared';
import { supportEmail } from '../support/support-email';
import { LedgerService } from '../ledger/ledger-service';
import { decryptPii, encryptPii } from '../security/pii';
import { winnerEmail, winnerMailSchema } from './winner-email';
import { readWinnerPickup } from './winner-pickup';
import { resultMailExtras } from './result-mail-extras';
import { watchLostEmail, watchLostMailSchema } from './watch-lost-email';
import { enqueueBidderLosses, enqueueWatchResults } from './watch-results';
import { outbidEmail } from './outbid-email';
import {
  withdrawalEmail,
  withdrawalMailSchema,
} from '../withdrawals/withdrawal-email';
import type { EmailMessage, MailDelivery } from '../email/mail-delivery';
import { sendLogged } from '../email/email-service';
import {
  WELCOME_TEMPLATE,
  welcomeEmail,
  welcomeMailSchema,
} from '../auth/welcome-email';
import {
  createMailDelivery,
  isReservedRecipient,
} from '../email/mail-delivery';
import {
  configuredSearchEngine,
  type SearchEngine,
} from '../search/meilisearch-engine';
import {
  enqueueSavedSearchDigests,
  scanSavedSearches,
} from '../saved-searches/saved-search-alerts';
import {
  WATCH_ENDING_TEMPLATE,
  enqueueWatchEndingReminders,
  watchEndingItems,
  watchEndingMailSchema,
} from './watch-ending';
import { watchEndingEmail } from './watch-ending-email';
import {
  STAFF_INVITE_TEMPLATE,
  staffInviteEmail,
  staffInviteMailSchema,
  staffInviteStillValid,
} from '../staff-admin/staff-invite-email';
import {
  STAFF_SECURITY_TEMPLATE,
  staffResetStillValid,
  staffSecurityEmail,
  staffSecurityKept,
  staffSecurityMailSchema,
} from '../auth/staff-security-email';
import {
  SAVED_SEARCH_DIGEST_TEMPLATE,
  SAVED_SEARCH_INSTANT_TEMPLATE,
  savedSearchEmail,
  savedSearchMailItems,
  savedSearchMailSchema,
} from '../saved-searches/saved-search-email';

const envelope = z
  .object({
    emailCiphertext: z.string().nullable(),
    message: z.unknown(),
    deliveryMode: z.enum(['smtp', 'preview', 'off']).optional(),
  })
  .strict();
export class NotificationService {
  private readonly searchEngine: SearchEngine | undefined;
  private readonly savedSearchesEnabled: boolean;
  constructor(
    private readonly ledger: LedgerService,
    private readonly mail?: MailDelivery,
    options: {
      searchEngine?: SearchEngine;
      savedSearchesEnabled?: boolean;
    } = {},
  ) {
    this.searchEngine = options.searchEngine ?? configuredSearchEngine();
    this.savedSearchesEnabled =
      options.savedSearchesEnabled ??
      process.env.SAVED_SEARCHES_ENABLED === 'true';
  }
  async deliver(supportOnly = false) {
    if (!supportOnly) {
      try {
        await flushLotMessages(this.ledger);
      } catch {
        console.warn(
          'Bidder message dispatch will retry; other notification delivery continues.',
        );
      }
    }
    if (!supportOnly) await enqueueWatchLaunches(this.ledger.db);
    if (!supportOnly) {
      try {
        await enqueueWatchEndingReminders(this.ledger.db);
      } catch {
        console.warn(
          'Ending-soon reminders will retry; other notification delivery continues.',
        );
      }
    }
    if (!supportOnly) {
      try {
        await scanSavedSearches(
          this.ledger.db,
          this.searchEngine,
          this.savedSearchesEnabled,
        );
        await enqueueSavedSearchDigests(
          this.ledger.db,
          this.savedSearchesEnabled,
        );
      } catch {
        console.warn(
          'Saved-search alerts will retry; other notification delivery continues.',
        );
      }
    }
    await new StaffActivityService(this.ledger).flush();
    await new NativePushService(this.ledger).deliver();
    if (!supportOnly) {
      try {
        await new AdminAlertService(this.ledger.db).deliver();
      } catch {
        console.warn('Admin WhatsApp alerts will retry.');
      }
    }
    if (!supportOnly) await enqueueWatchResults(this.ledger.db);
    if (!supportOnly) await enqueueBidderLosses(this.ledger.db);
    if (!supportOnly) {
      try {
        await new ContactService(this.ledger.db, this.mail).deliver();
      } catch {
        console.warn('Contact form delivery will retry.');
      }
    }
    const delivery =
      this.mail ??
      createMailDelivery(
        process.env.AUTH_MODE,
        process.env,
        'receipts@auction-ng.test',
      );
    if (!delivery) return;
    // Bound network time while pending rows are locked by the delivery transaction.
    const batchSize = process.env.AUTH_MODE === 'smtp' ? 5 : 20;
    await this.ledger.db.$transaction(
      async (tx) => {
        const rows = supportOnly
          ? await tx.$queryRaw<
              { id: string }[]
            >`SELECT id FROM notifications WHERE template IN ('support-v1','staff-activity-v1') AND status='pending' ORDER BY created_at,id LIMIT ${batchSize} FOR UPDATE SKIP LOCKED`
          : await tx.$queryRaw<
              { id: string }[]
            >`SELECT id FROM notifications WHERE template IN ('auction-result-v1','watch-lost-v1','watch-launch-v1','outbid-v1','lot-message-v1','withdrawal-v1','support-v1','prebid-v1','bid-cancellation-v1','staff-refund-v1','invoice-v1','pickup-storage-v1','welcome-v1','bid-placed-v1','wallet-funded-v1','saved-search-instant-v1','saved-search-digest-v1','staff-invite-v1','staff-security-v1','buyer-security-v1','watch-ending-v1') AND status='pending' ORDER BY created_at,id LIMIT ${batchSize} FOR UPDATE SKIP LOCKED`;
        for (const { id } of rows) {
          const row = await tx.notification.findUniqueOrThrow({
            where: { id },
          });
          if (
            row.template === 'pickup-storage-v1' &&
            !(await storageNoticeRelevant(tx, row.reference))
          ) {
            await tx.notification.update({
              where: { id },
              data: { status: 'failed' },
            });
            continue;
          }
          if (
            row.template === 'watch-launch-v1' &&
            !(await watchLaunchStillRelevant(tx, row.reference))
          ) {
            await tx.notification.update({
              where: { id },
              data: { status: 'failed' },
            });
            continue;
          }
          let staffPermissions: StaffPermission[] | undefined;
          if (row.template === 'staff-activity-v1') {
            await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(715,1)`;
            const access = await staffAccess(tx, row.userId).catch(
              () => undefined,
            );
            if (
              !access ||
              !row.staffPermission ||
              !staffNotificationPermissions(access.permissions).some(
                (p) => p === row.staffPermission,
              )
            ) {
              await tx.notification.update({
                where: { id },
                data: { status: 'failed' },
              });
              continue;
            }
            staffPermissions = access.permissions;
          }
          const payload = envelope.parse(
            JSON.parse(
              decryptPii(Buffer.from(row.payloadCiphertext), 'notification'),
            ),
          );
          if (staffPermissions) {
            const message = staffNoticeMessageSchema.parse(payload.message);
            payload.message = {
              ...message,
              href: staffNotificationHref(
                message.href,
                row.staffPermission,
                staffPermissions,
              ),
            };
          }
          if (!payload.emailCiphertext) {
            await tx.notification.update({
              where: { id },
              data: { status: 'failed' },
            });
            continue;
          }
          const email = z
            .email()
            .parse(
              decryptPii(
                Buffer.from(payload.emailCiphertext, 'base64'),
                'email',
              ),
            );
          if (process.env.AUTH_MODE === 'smtp' && isReservedRecipient(email)) {
            await tx.notification.update({
              where: { id },
              data: { status: 'failed' },
            });
            continue;
          }
          // Logged in the person's email history; not sent to an address
          // that bounced or complained (2026-12-01).
          const send = (content: EmailMessage) =>
            sendLogged(tx, delivery, {
              userId: row.userId,
              to: email,
              kind: 'service',
              content,
              templateKey: row.template,
              notificationId: row.id,
              idempotencyKey: `auction-ng/notification/${row.id}`,
            });
          if (row.template === WATCH_ENDING_TEMPLATE) {
            // Items bid on, unwatched or closed since are left out; nothing
            // is sent when none are left or reminders were switched off.
            const mail = watchEndingMailSchema.safeParse(payload.message);
            const found = mail.success
              ? await watchEndingItems(tx, row.userId, mail.data)
              : undefined;
            const content = found
              ? watchEndingEmail(found.items, found.user?.name)
              : null;
            if (!content || !(await send(content))) {
              await tx.notification.update({
                where: { id },
                data: { status: 'failed' },
              });
              continue;
            }
            await tx.notification.update({
              where: { id },
              data: { status: 'sent', sentAt: new Date() },
            });
            continue;
          }
          if (row.template === STAFF_SECURITY_TEMPLATE) {
            // Reset links go only while they work and are dropped once sent.
            const mail = staffSecurityMailSchema.safeParse(payload.message);
            if (
              !mail.success ||
              !(await staffResetStillValid(tx, mail.data)) ||
              !(await send(staffSecurityEmail(mail.data)))
            ) {
              await tx.notification.update({
                where: { id },
                data: { status: 'failed' },
              });
              continue;
            }
            await tx.notification.update({
              where: { id },
              data: {
                status: 'sent',
                sentAt: new Date(),
                payloadCiphertext: encryptPii(
                  JSON.stringify({
                    emailCiphertext: null,
                    message: staffSecurityKept(mail.data),
                  }),
                  'notification',
                ),
              },
            });
            continue;
          }
          if (row.template === STAFF_INVITE_TEMPLATE) {
            // Not sent if the invitation was used, deleted or expired first.
            const mail = staffInviteMailSchema.safeParse(payload.message);
            if (
              !mail.success ||
              !(await staffInviteStillValid(tx, mail.data)) ||
              !(await send(staffInviteEmail(mail.data)))
            ) {
              await tx.notification.update({
                where: { id },
                data: { status: 'failed' },
              });
              continue;
            }
            // The one-time link is not kept once the email has gone.
            const kept = {
              name: mail.data.name,
              role: mail.data.role,
              invitedBy: mail.data.invitedBy,
              expiresAt: mail.data.expiresAt,
            };
            await tx.notification.update({
              where: { id },
              data: {
                status: 'sent',
                sentAt: new Date(),
                payloadCiphertext: encryptPii(
                  JSON.stringify({ emailCiphertext: null, message: kept }),
                  'notification',
                ),
              },
            });
            continue;
          }
          if (
            row.template === SAVED_SEARCH_INSTANT_TEMPLATE ||
            row.template === SAVED_SEARCH_DIGEST_TEMPLATE
          ) {
            // Items are read now; ones that closed since are left out, and
            // nothing is sent when none are left. Switching alerts off
            // stops queued ones too.
            const mail = savedSearchMailSchema.safeParse(payload.message);
            const user = await tx.user.findUnique({
              where: { id: row.userId },
              select: { name: true, status: true, savedSearchDigest: true },
            });
            const content =
              mail.success &&
              this.savedSearchesEnabled &&
              user?.status === 'active' &&
              (row.template === SAVED_SEARCH_INSTANT_TEMPLATE ||
                user.savedSearchDigest)
                ? savedSearchEmail(
                    mail.data,
                    await savedSearchMailItems(tx, mail.data),
                    user.name,
                  )
                : null;
            if (!content || !(await send(content))) {
              await tx.notification.update({
                where: { id },
                data: { status: 'failed' },
              });
              continue;
            }
            await tx.notification.update({
              where: { id },
              data: { status: 'sent', sentAt: new Date() },
            });
            continue;
          }
          // The buyer's first name and the item photo are read at send time,
          // so queued messages stay small and older ones gain them too.
          let extras: Awaited<ReturnType<typeof resultMailExtras>> = {};
          if (
            row.template === 'auction-result-v1' ||
            row.template === 'watch-lost-v1'
          ) {
            const lotNumber = z
              .object({ lotNumber: z.string().min(1).max(40) })
              .safeParse(payload.message);
            if (lotNumber.success)
              extras = await resultMailExtras(
                tx,
                row.userId,
                lotNumber.data.lotNumber,
              );
          }
          // Older queued receipts predate fee snapshots. Resolve their immutable
          // settlement policy rather than using today's marketplace settings.
          if (row.template === 'auction-result-v1') {
            // A receipt from before 2026-11-27 may say payment_due/defaulted;
            // those wins no longer exist. Skip it rather than throw, which
            // would roll back and block the whole delivery batch.
            const parsed = winnerMailSchema.safeParse(payload.message);
            if (!parsed.success) {
              await tx.notification.update({
                where: { id },
                data: { status: 'failed' },
              });
              continue;
            }
            const message = parsed.data;
            message.pickup = await readWinnerPickup(
              tx,
              row.userId,
              message.invoiceNumber,
              message.lotNumber,
            );
            if (message.saleType === 'auction' && !message.feeRates) {
              const settlement = await tx.lotSettlement.findFirst({
                where: { invoice: { number: message.invoiceNumber } },
                include: { feePolicy: true },
              });
              if (settlement) {
                const rules = effectiveAuctionFeeRules({
                  ...settlement.feePolicy,
                  lotFeeKobo: fromLedgerKobo(settlement.feePolicy.lotFeeKobo),
                });
                message.feeRates = {
                  premiumBps: rules.premiumBps,
                  vatBps: rules.vatBps,
                };
              }
            }
            payload.message = message;
          }
          const sent = await send(
            row.template === WELCOME_TEMPLATE
              ? welcomeEmail(welcomeMailSchema.parse(payload.message))
              : row.template === BUYER_SECURITY_TEMPLATE
                ? buyerSecurityEmail(payload.message)
                : row.template === 'lot-message-v1'
                  ? lotMessageEmail(payload.message)
                  : row.template === 'watch-launch-v1'
                    ? watchLaunchEmail(payload.message)
                    : row.template === 'staff-activity-v1'
                      ? staffActivityEmail(payload.message)
                      : row.template === 'pickup-storage-v1'
                        ? storageEmail(payload.message)
                        : row.template === 'invoice-v1'
                          ? invoiceEmail(payload.message)
                          : row.template === 'staff-refund-v1'
                            ? refundEmail(payload.message)
                            : row.template === 'bid-cancellation-v1'
                              ? bidCancellationEmail(payload.message)
                              : row.template === 'prebid-v1'
                                ? preBidEmail(payload.message)
                                : row.template === 'support-v1'
                                  ? supportEmail(payload.message)
                                  : row.template === 'withdrawal-v1'
                                    ? withdrawalEmail(
                                        withdrawalMailSchema.parse(
                                          payload.message,
                                        ),
                                      )
                                    : row.template === 'bid-placed-v1'
                                      ? bidPlacedEmail(
                                          watchLostMailSchema.parse(
                                            payload.message,
                                          ),
                                        )
                                      : row.template === 'wallet-funded-v1'
                                        ? walletFundedEmail(
                                            walletFundedMailSchema.parse(
                                              payload.message,
                                            ),
                                          )
                                        : row.template === 'outbid-v1'
                                          ? outbidEmail(
                                              watchLostMailSchema.parse(
                                                payload.message,
                                              ),
                                            )
                                          : row.template === 'watch-lost-v1'
                                            ? watchLostEmail(
                                                watchLostMailSchema.parse(
                                                  payload.message,
                                                ),
                                                extras,
                                              )
                                            : winnerEmail(
                                                winnerMailSchema.parse(
                                                  payload.message,
                                                ),
                                                extras,
                                              ),
          );
          if (!sent) {
            await tx.notification.update({
              where: { id },
              data: { status: 'failed' },
            });
            continue;
          }
          await tx.notification.update({
            where: { id },
            data: {
              status: 'sent',
              sentAt: new Date(),
              ...(row.template === 'staff-activity-v1'
                ? {
                    payloadCiphertext: encryptPii(
                      JSON.stringify({
                        ...payload,
                        deliveryMode: staffEmailMode(),
                      }),
                      'notification',
                    ),
                  }
                : {}),
            },
          });
        }
      },
      { maxWait: 5000, timeout: 120000 },
    );
  }
}
