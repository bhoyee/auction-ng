import {
  BuyersAdminController,
  BuyerStatsController,
} from './buyers/buyers-admin-controller';
import { BuyersAdminService } from './buyers/buyers-admin-service';
import { BuyerStatsService } from './buyers/buyer-stats';
import { BuyerDetailService } from './buyers/buyer-detail-service';
import { BuyerEmailService } from './buyers/buyer-email-service';
import { StrikeReasonService } from './buyers/strike-reason-service';
import { EmailGroupService } from './buyers/email-group-service';
import {
  EmailGroupController,
  EmailGroupRunController,
} from './buyers/email-group-controller';
import { EmailController } from './email/email-controller';
import { EmailSender } from './email/email-service';
import { ContactController } from './contact/contact-controller';
import { ContactService } from './contact/contact-service';
import { StaffAdminService } from './staff-admin/staff-admin-service';
import { OverviewMaintenanceController } from './staff-admin/overview-maintenance-controller';
import {
  LiveMonitorController,
  LiveMonitorMaintenanceController,
} from './staff-admin/live-monitor-controller';
import { LiveMonitorService } from './staff-admin/live-monitor-service';
import { PickupStorageService } from './pickup/storage-service';
import { PickupStorageController } from './pickup/storage-controller';
import { StaffBidReviewService } from './staff-admin/staff-bid-review-service';
import { StaffSetupService } from './staff-admin/staff-setup-service';
import { LotSetupController } from './lot-setup/lot-setup-controller';
import { CategoryService } from './lot-setup/category-service';
import { LocationService } from './lot-setup/location-service';
import { CatalogService } from './lot-setup/catalog-service';
import { TrashService } from './lot-setup/trash-service';
import { StaffActivityService } from './staff-admin/staff-activity-service';
import { StaffAdminController } from './staff-admin/staff-admin-controller';
import { NativePushController } from './native-push/native-push-controller';
import { NativePushService } from './native-push/native-push-service';
import 'reflect-metadata';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { SupportService } from './support/support-service';
import { BidCancellationService } from './bids/bid-cancellation-service';
import { BidCancellationController } from './bids/bid-cancellation-controller';
import { SupportController } from './support/support-controller';
import { SupportDeliveryController } from './support/support-delivery-controller';
import { SupportTicketController } from './support/support-ticket-controller';
import { ServiceNoticeController } from './support/service-notice-controller';
import { ServiceNoticeService } from './support/service-notice-service';
import { SupportTicketService } from './support/support-ticket-service';
import { SupportTicketCheck } from './support/support-ticket-check';
import { SupportRetentionService } from './support/support-retention';
import { SupportComposerService } from './support/support-composer-service';
import { SupportComposerController } from './support/support-composer-controller';
import {
  HelpController,
  SupportHelpAdminController,
} from './support/support-help-controller';
import { HelpArticleService } from './support/help-article-service';
import { SupportAssistantService } from './support/support-assistant-service';
import { ArrivalService } from './pickup/arrival-service';
import { ArrivalController } from './pickup/arrival-controller';
import { VisitController } from './pickup/visit-controller';
import { VisitService } from './pickup/visit-service';
import {
  BuyerController,
  PublicBidHistoryController,
} from './buyers/buyer-controller';
import { BuyerService } from './buyers/buyer-service';
import { SearchHistoryController } from './search-history/search-history-controller';
import { SearchHistoryService } from './search-history/search-history-service';
import { SavedSearchController } from './saved-searches/saved-search-controller';
import { SavedSearchService } from './saved-searches/saved-search-service';
import { Controller, Get, Module, Header } from '@nestjs/common';
import { APP_GUARD, NestFactory, Reflector } from '@nestjs/core';
import { AuthController } from './auth/auth-controller';
import { AuthService, type AuthOptions } from './auth/auth-service';
import { TwoFactorService } from './auth/two-factor-service';
import { TwoFactorController } from './auth/two-factor-controller';
import { PurchaseUnlockService } from './auth/purchase-unlock-service';
import { PurchaseUnlockController } from './auth/purchase-unlock-controller';
import { StaffConfirmController } from './policy/staff-confirm-controller';
import { routeOf, StaffPolicyGuard } from './policy/staff-policy-guard';
import { SessionRiskService } from './session-risk/session-risk-service';
import { StaffPolicyService } from './policy/staff-policy-service';
import { requestContextMiddleware } from './security/request-context';
import { stallWatchMiddleware } from './stall-watch';
import { AuthGuard, Public, RolesGuard } from './auth/auth-guard';
import { SafeExceptionFilter } from './auth/safe-exception-filter';
import { LedgerService } from './ledger/ledger-service';
import { WalletController } from './ledger/wallet-controller';
import { PaymentController } from './payments/payment-controller';
import { WalletControlsController } from './payments/wallet-controls-controller';
import { WalletControlsService } from './payments/wallet-controls-service';
import { AuctionFeeController } from './bids/auction-fee-controller';
import { PreBidController } from './prebids/prebid-controller';
import { PreBidService } from './prebids/prebid-service';
import { PaymentService } from './payments/payment-service';
import { WithdrawalService } from './withdrawals/withdrawal-service';
import {
  WithdrawalController,
  WithdrawalReviewController,
  WithdrawalWorkerController,
} from './withdrawals/withdrawal-controller';
import { PurchaseService } from './purchases/purchase-service';
import { PurchaseController } from './purchases/purchase-controller';
import { PaystackProvider } from './payments/paystack-provider';
import type { PaymentProvider } from './payments/payment-provider';
import { CatalogueService } from './catalogue/catalogue-service';
import {
  CatalogueController,
  CatalogueAdminController,
} from './catalogue/catalogue-controller';
import { configuredImageStore, type ImageStore } from './catalogue/image-store';
import { LocalImageStore } from './catalogue/local-image-store';
import {
  configuredSearchEngine,
  type SearchEngine,
} from './search/meilisearch-engine';
import { SearchService } from './search/search-service';
import { SearchController } from './search/search-controller';
import { BidService } from './bids/bid-service';
import { BidController } from './bids/bid-controller';
import { ClosingService } from './closing/closing-service';
import { RelistController } from './closing/relist-controller';
import { RiskController } from './risk/risk-controller';
import { RiskService } from './risk/risk-service';
import { RiskScanController } from './risk/risk-scan-controller';
import { DiskCheckController } from './alerts/disk-check-controller';
import { SystemHealthController } from './system-health/system-health-controller';
import {
  liveSystemHealthProbes,
  SystemHealthService,
} from './system-health/system-health-service';
import { ExpenseController } from './expenses/expense-controller';
import { ExpenseService } from './expenses/expense-service';
import { FinanceOverviewController } from './finance/finance-overview-controller';
import { FinanceOverviewService } from './finance/finance-overview-service';
import { ReportController } from './reports/report-controller';
import { ReportService } from './reports/report-service';
import {
  ReportExportController,
  ReportExportFileController,
  ReportExportRunController,
} from './reports/exports/export-controller';
import { ReportExportService } from './reports/exports/export-service';
import {
  ReportScheduleController,
  ReportScheduleRunController,
  ReportUnsubscribeController,
} from './reports/schedules/schedule-controller';
import { ReportScheduleService } from './reports/schedules/schedule-service';
import type { MailDelivery } from './email/mail-delivery';
import {
  LedgerMaintenanceController,
  WalletLedgerController,
  WalletPageController,
} from './finance/wallet-ledger-controller';
import { WalletLedgerService } from './finance/wallet-ledger-service';
import { WalletFreezeService } from './finance/wallet-freeze-service';
import { LedgerIntegrityService } from './finance/ledger-integrity-service';
import {
  ReconciliationController,
  ReconciliationJobController,
} from './reconciliation/reconciliation-controller';
import { ReconciliationService } from './reconciliation/reconciliation-service';
import { DiskCheckService } from './alerts/disk-check';
import { BackupCheckService } from './engineering/backup-check';
import { EngineeringController } from './engineering/engineering-controller';
import { EngineeringService } from './engineering/engineering-service';
import { MobileLogsService } from './engineering/mobile-logs-service';
import { RiskScanService } from './risk/risk-scan';
import {
  BuyerInvoiceController,
  InvoiceController,
  InvoiceMaintenanceController,
} from './invoices/invoice-controller';
import { InvoiceService } from './invoices/invoice-service';
import { RefundsPayoutsController } from './refunds-payouts/queue-controller';
import { RefundsPayoutsService } from './refunds-payouts/queue-service';
import { PayoutRulesService } from './refunds-payouts/payout-rules-service';
import { BatchController } from './batches/batch-controller';
import { BatchMaintenanceController } from './batches/batch-maintenance-controller';
import { BatchService } from './batches/batch-service';
import { LotsAdminController } from './lots/lots-admin-controller';
import { LotsAdminService } from './lots/lots-admin-service';
import { RecordRetentionService } from './records/retention-service';
import {
  RecordMaintenanceController,
  RecordRetentionController,
} from './records/retention-controller';
import { RelistService } from './closing/relist-service';
import { RelistSettingsService } from './closing/relist-settings-service';
import { ClosingController } from './closing/closing-controller';
import { NotificationService } from './closing/notification-service';
import { PickupPassController } from './closing/pickup-pass-controller';
import {
  ApiOkResponse,
  ApiProperty,
  DocumentBuilder,
  SwaggerModule,
} from '@nestjs/swagger';

class HealthDto {
  @ApiProperty({ type: String, enum: ['ok'], example: 'ok' })
  status = 'ok' as const;
}

@Controller()
class HealthController {
  @Get('time')
  @Public()
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['serverTime'],
      properties: { serverTime: { type: 'string', format: 'date-time' } },
    },
  })
  time() {
    return { serverTime: new Date().toISOString() };
  }
  @Get('health')
  @Public()
  @ApiOkResponse({ type: HealthDto, description: 'API process is running.' })
  health(): HealthDto {
    return { status: 'ok' };
  }
}

export async function createApi(
  options: AuthOptions & {
    paymentProvider?: PaymentProvider;
    imageStore?: ImageStore;
    searchEngine?: SearchEngine;
    bidOptions?: ConstructorParameters<typeof BidService>[1];
    /** Tests switch saved searches on without the environment. */
    savedSearchesEnabled?: boolean;
    /** Tests catch scheduled report emails. */
    reportMail?: MailDelivery;
    /** Tests replace the live System health probes. */
    systemHealth?: SystemHealthService;
    /** Tests point Engineering at their own server reports. */
    engineering?: EngineeringService;
    /** Tests replace Sentry. */
    mobileLogs?: MobileLogsService;
  } = {},
) {
  const auth = new AuthService(options);
  const ledger = new LedgerService(
    options.databaseUrl ?? process.env.DATABASE_URL,
  );
  // One store for catalogue and support (a local store signs its own URLs).
  const imageStore = options.imageStore ?? configuredImageStore();
  const catalogue = new CatalogueService(options.databaseUrl, imageStore);
  const bids = new BidService(ledger, {
    prefix: process.env.BID_NAMESPACE || undefined,
    ...options.bidOptions,
  });
  catalogue.readDealStates = (ids) => bids.publicBrowseStates(ids);
  if (
    process.env.BIDS_ENABLED === 'true' &&
    (!process.env.BID_MAINTENANCE_TOKEN ||
      process.env.BID_MAINTENANCE_TOKEN.length < 32)
  )
    throw new Error('Bid maintenance token is required when enabling bids.');
  try {
    await bids.start();
  } catch {
    // Keep ledger/account reads available while the bid engine fails closed.
    console.warn(
      'Bidding is paused pending Redis configuration or recovery review.',
    );
  }
  auth.beforeSessionRevocation = (ids) => bids.revokeSessions(ids);
  await auth.revokeLegacyBuyerSessions();
  const searchEngine = options.searchEngine ?? configuredSearchEngine();
  const search = new SearchService(catalogue, searchEngine);
  const savedSearchesEnabled =
    options.savedSearchesEnabled ??
    process.env.SAVED_SEARCHES_ENABLED === 'true';
  const provider =
    options.paymentProvider ??
    (process.env.PAYSTACK_SECRET_KEY
      ? new PaystackProvider(process.env.PAYSTACK_SECRET_KEY, fetch, {
          testBank: process.env.PAYSTACK_TEST_BANK === 'true',
        })
      : undefined);
  const payments = new PaymentService(ledger, provider);
  const staffAdmin = new StaffAdminService(ledger, auth, bids, catalogue);
  const storage = new PickupStorageService(ledger, staffAdmin, provider);
  payments.handleStoragePayment = (transfer, reference) =>
    storage.handlePayment(transfer, reference);
  const withdrawals = new WithdrawalService(ledger, auth, provider);
  withdrawals.fenceEligibility = (tx, userId) =>
    bids.fenceEligibility(tx, userId);
  payments.handleProviderEvent = (event, data) =>
    withdrawals.providerEvent(event, data);
  const purchases = new PurchaseService(ledger, bids, provider);
  payments.handlePurchasePayment = (transfer, reference) =>
    purchases.handlePayment(transfer, reference);
  const closing = new ClosingService(ledger, bids);
  const preBids = new PreBidService(ledger, bids);
  const support = new SupportService(auth, imageStore);
  const supportTickets = new SupportTicketService(ledger, support);
  const supportChecks = new SupportTicketCheck(ledger, bids.prefix);
  const supportRetention = new SupportRetentionService(ledger, imageStore);
  const supportComposer = new SupportComposerService(ledger, support);
  support.afterHandoff = () => supportTickets.route();
  // Support part 3a: help articles and the guided assistant.
  const helpArticles = new HelpArticleService(auth.db);
  const supportAssistant = new SupportAssistantService(auth.db, helpArticles);
  support.assistant = supportAssistant;
  supportComposer.articles = helpArticles;
  supportComposer.assistant = supportAssistant;
  const cancellations = new BidCancellationService(ledger, bids, support);
  closing.beforeRun = async () => {
    await cancellations.maintain();
    await purchases.maintain();
    try {
      await preBids.maintain();
    } catch {
      console.error(
        'Pre-bid launch/release needs retry. Existing live auctions will continue closing.',
      );
    }
  };
  @Module({
    controllers: [
      PickupStorageController,
      StaffAdminController,
      OverviewMaintenanceController,
      LiveMonitorController,
      LiveMonitorMaintenanceController,
      NativePushController,
      BidCancellationController,
      PreBidController,
      AuctionFeeController,
      SupportController,
      SupportDeliveryController,
      SupportTicketController,
      ServiceNoticeController,
      SupportComposerController,
      HelpController,
      SupportHelpAdminController,
      HealthController,
      ArrivalController,
      VisitController,
      AuthController,
      TwoFactorController,
      PurchaseUnlockController,
      StaffConfirmController,
      WalletController,
      PaymentController,
      WalletControlsController,
      WithdrawalController,
      WithdrawalReviewController,
      WithdrawalWorkerController,
      PurchaseController,
      CatalogueController,
      CatalogueAdminController,
      RelistController,
      RiskController,
      RiskScanController,
      DiskCheckController,
      SystemHealthController,
      EngineeringController,
      ExpenseController,
      FinanceOverviewController,
      ReportController,
      ReportExportController,
      ReportExportFileController,
      ReportExportRunController,
      ReportScheduleController,
      ReportUnsubscribeController,
      ReportScheduleRunController,
      WalletLedgerController,
      WalletPageController,
      LedgerMaintenanceController,
      ReconciliationController,
      ReconciliationJobController,
      LotsAdminController,
      BatchController,
      BatchMaintenanceController,
      RecordRetentionController,
      RecordMaintenanceController,
      InvoiceController,
      BuyerInvoiceController,
      RefundsPayoutsController,
      InvoiceMaintenanceController,
      SearchController,
      BidController,
      ClosingController,
      PickupPassController,
      BuyerController,
      SearchHistoryController,
      SavedSearchController,
      PublicBidHistoryController,
      LotSetupController,
      ContactController,
      EmailController,
      BuyersAdminController,
      BuyerStatsController,
      EmailGroupController,
      EmailGroupRunController,
    ],
    providers: [
      {
        provide: LiveMonitorService,
        useFactory: (staff: StaffAdminService, engine: BidService) =>
          new LiveMonitorService(staff, engine),
        inject: [StaffAdminService, BidService],
      },
      { provide: PickupStorageService, useValue: storage },
      {
        provide: StaffAdminService,
        useValue: staffAdmin,
      },
      {
        provide: StaffSetupService,
        useFactory: (s: StaffAdminService) => new StaffSetupService(s),
        inject: [StaffAdminService],
      },
      {
        provide: CategoryService,
        useFactory: (s: StaffAdminService) => new CategoryService(s),
        inject: [StaffAdminService],
      },
      {
        provide: LocationService,
        useFactory: (s: StaffAdminService) => new LocationService(s),
        inject: [StaffAdminService],
      },
      {
        provide: TrashService,
        useFactory: (s: StaffAdminService) => new TrashService(s),
        inject: [StaffAdminService],
      },
      {
        provide: BatchService,
        useFactory: (s: StaffAdminService) => new BatchService(s),
        inject: [StaffAdminService],
      },
      {
        provide: ExpenseService,
        useFactory: (s: StaffAdminService) => new ExpenseService(s),
        inject: [StaffAdminService],
      },
      {
        provide: FinanceOverviewService,
        useFactory: (s: StaffAdminService) => new FinanceOverviewService(s),
        inject: [StaffAdminService],
      },
      {
        provide: ReportService,
        useFactory: (s: StaffAdminService) => new ReportService(s),
        inject: [StaffAdminService],
      },
      {
        provide: ReportExportService,
        useFactory: (s: StaffAdminService, r: ReportService) =>
          new ReportExportService(s, r, imageStore),
        inject: [StaffAdminService, ReportService],
      },
      {
        provide: ReportScheduleService,
        useFactory: (s: StaffAdminService, r: ReportService) =>
          new ReportScheduleService(s, r, options.reportMail),
        inject: [StaffAdminService, ReportService],
      },
      {
        provide: WalletLedgerService,
        useFactory: (s: StaffAdminService) => new WalletLedgerService(s),
        inject: [StaffAdminService],
      },
      {
        provide: WalletFreezeService,
        useFactory: (s: StaffAdminService) =>
          new WalletFreezeService(s, withdrawals),
        inject: [StaffAdminService],
      },
      {
        provide: LedgerIntegrityService,
        useFactory: (s: StaffAdminService) => new LedgerIntegrityService(s),
        inject: [StaffAdminService],
      },
      {
        provide: ReconciliationService,
        useFactory: (s: StaffAdminService) =>
          new ReconciliationService(s, payments, provider, {
            ledger,
            withdrawals,
            support,
          }),
        inject: [StaffAdminService],
      },
      {
        provide: InvoiceService,
        useFactory: (s: StaffAdminService) => new InvoiceService(s, support),
        inject: [StaffAdminService],
      },
      {
        provide: RefundsPayoutsService,
        useFactory: (s: StaffAdminService, i: InvoiceService) =>
          new RefundsPayoutsService(s, i, withdrawals),
        inject: [StaffAdminService, InvoiceService],
      },
      {
        provide: PayoutRulesService,
        useValue: new PayoutRulesService(ledger),
      },
      {
        provide: CatalogService,
        useFactory: (s: StaffAdminService, c: CategoryService) =>
          new CatalogService(s, c),
        inject: [StaffAdminService, CategoryService],
      },
      {
        provide: StaffBidReviewService,
        useFactory: (s: StaffAdminService) => new StaffBidReviewService(s),
        inject: [StaffAdminService],
      },
      {
        provide: StaffActivityService,
        useValue: new StaffActivityService(ledger),
      },
      { provide: NativePushService, useValue: new NativePushService(ledger) },
      { provide: BidCancellationService, useValue: cancellations },
      { provide: PreBidService, useValue: preBids },
      {
        provide: SupportService,
        useValue: support,
      },
      { provide: SupportTicketService, useValue: supportTickets },
      { provide: SupportTicketCheck, useValue: supportChecks },
      {
        provide: ServiceNoticeService,
        useValue: new ServiceNoticeService(ledger),
      },
      { provide: SupportRetentionService, useValue: supportRetention },
      { provide: SupportComposerService, useValue: supportComposer },
      { provide: HelpArticleService, useValue: helpArticles },
      { provide: SupportAssistantService, useValue: supportAssistant },
      { provide: ArrivalService, useValue: new ArrivalService(ledger) },
      { provide: VisitService, useValue: new VisitService(ledger) },
      {
        provide: BuyerService,
        useValue: new BuyerService(options.databaseUrl),
      },
      {
        provide: SearchHistoryService,
        useValue: new SearchHistoryService(ledger.db),
      },
      {
        provide: SavedSearchService,
        useValue: new SavedSearchService(
          ledger.db,
          savedSearchesEnabled,
          catalogue,
        ),
      },
      { provide: AuthService, useValue: auth },
      { provide: ContactService, useValue: new ContactService(ledger.db) },
      { provide: TwoFactorService, useValue: new TwoFactorService(auth) },
      {
        provide: PurchaseUnlockService,
        useValue: new PurchaseUnlockService(auth),
      },
      {
        provide: StaffPolicyService,
        useValue: new StaffPolicyService(auth, new SessionRiskService(auth)),
      },
      { provide: LedgerService, useValue: ledger },
      { provide: EmailSender, useValue: new EmailSender(ledger.db) },
      {
        provide: BuyersAdminService,
        useValue: new BuyersAdminService(ledger.db),
      },
      {
        provide: BuyerDetailService,
        useValue: new BuyerDetailService(ledger),
      },
      {
        provide: BuyerEmailService,
        useValue: new BuyerEmailService(ledger),
      },
      {
        provide: StrikeReasonService,
        useValue: new StrikeReasonService(ledger),
      },
      {
        provide: EmailGroupService,
        useValue: new EmailGroupService(ledger),
      },
      {
        provide: BuyerStatsService,
        useValue: new BuyerStatsService(ledger.db),
      },
      { provide: BidService, useValue: bids },
      { provide: ClosingService, useValue: closing },
      { provide: PurchaseService, useValue: purchases },
      {
        provide: NotificationService,
        useValue: new NotificationService(ledger, undefined, {
          searchEngine,
          savedSearchesEnabled,
        }),
      },
      { provide: CatalogueService, useValue: catalogue },
      { provide: RelistService, useValue: new RelistService(ledger, bids) },
      { provide: LotsAdminService, useValue: new LotsAdminService(ledger) },
      {
        // Deleted items removed after 30 or 60 days (owner 2026-12-12).
        provide: RecordRetentionService,
        useFactory: (lots: LotsAdminService, trash: TrashService) =>
          new RecordRetentionService(staffAdmin, lots, trash),
        inject: [LotsAdminService, TrashService],
      },
      {
        provide: RelistSettingsService,
        useValue: new RelistSettingsService(ledger),
      },
      {
        provide: RiskService,
        useValue: new RiskService(ledger, staffAdmin, (tx, userId) =>
          bids.fenceEligibility(tx, userId),
        ),
      },
      { provide: DiskCheckService, useValue: new DiskCheckService(ledger.db) },
      {
        provide: BackupCheckService,
        useValue: new BackupCheckService(ledger.db),
      },
      {
        provide: EngineeringService,
        useValue: options.engineering ?? new EngineeringService(),
      },
      {
        provide: MobileLogsService,
        useValue: options.mobileLogs ?? new MobileLogsService(),
      },
      {
        provide: SystemHealthService,
        useValue:
          options.systemHealth ??
          new SystemHealthService(
            liveSystemHealthProbes(ledger.db, () => bids.systemPausedSince()),
          ),
      },
      {
        provide: RiskScanService,
        useValue: new RiskScanService(ledger, (tx, userId) =>
          bids.fenceEligibility(tx, userId),
        ),
      },
      { provide: SearchService, useValue: search },
      { provide: PaymentService, useValue: payments },
      {
        provide: WalletControlsService,
        useValue: new WalletControlsService(ledger),
      },
      { provide: WithdrawalService, useValue: withdrawals },
      {
        provide: APP_GUARD,
        useFactory: (service: AuthService, reflector: Reflector) =>
          new AuthGuard(service, reflector),
        inject: [AuthService, Reflector],
      },
      {
        provide: APP_GUARD,
        useFactory: (reflector: Reflector, policy: StaffPolicyService) =>
          new RolesGuard(reflector, (identity, context) =>
            policy.refused(identity, routeOf(context)),
          ),
        inject: [Reflector, StaffPolicyService],
      },
      {
        provide: APP_GUARD,
        useFactory: (policy: StaffPolicyService) =>
          new StaffPolicyGuard(policy),
        inject: [StaffPolicyService],
      },
    ],
  })
  class AppModule {}
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true,
  });
  const supportJson = (req: {
    url?: string;
    headers: { 'content-type'?: string };
  }) =>
    !!req.url?.startsWith('/support/') &&
    /^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '');
  // Lots CSV check/import carries up to 2,000 rows (about 4 MB).
  const lotsCsvJson = (req: {
    url?: string;
    headers: { 'content-type'?: string };
  }) =>
    /^\/admin\/inventory\/csv-(check|import)(\?|$)/.test(req.url ?? '') &&
    /^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '');
  // Batch attachments are base64 files of up to 5 MB.
  const batchFileJson = (req: {
    url?: string;
    headers: { 'content-type'?: string };
  }) =>
    /^\/admin\/batches\/[0-9a-f-]{36}\/files(\?|$)/.test(req.url ?? '') &&
    /^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '');
  // A recorded expense may carry a base64 receipt of up to 5 MB.
  const expenseJson = (req: {
    url?: string;
    method?: string;
    headers: { 'content-type'?: string };
  }) =>
    req.method === 'POST' &&
    /^\/admin\/expenses(\?|$)/.test(req.url ?? '') &&
    /^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '');
  // Support messages may carry up to three files (a PDF is up to 5 MB).
  // Don't say what the API runs on (2026-12-16).
  app.disable('x-powered-by');
  app.useBodyParser('json', { limit: '8mb', type: supportJson });
  app.useBodyParser('json', { limit: '8mb', type: expenseJson });
  app.useBodyParser('json', { limit: '8mb', type: batchFileJson });
  app.useBodyParser('json', { limit: '5mb', type: lotsCsvJson });
  app.useBodyParser('json', {
    limit: '100kb',
    type: (req) =>
      !supportJson(req) &&
      !lotsCsvJson(req) &&
      !batchFileJson(req) &&
      !expenseJson(req) &&
      /^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? ''),
  });
  // After the body parsers: reading a body would lose the request's context.
  app.use(requestContextMiddleware);
  // Lists requests in progress for the stall warnings (paths only).
  app.use(stallWatchMiddleware);
  app.useGlobalFilters(new SafeExceptionFilter());
  // Development photo uploads (PUT) are allowed on these routes only.
  if (imageStore instanceof LocalImageStore)
    app.use(imageStore.handler(auth.origins));
  app.enableCors({
    origin: auth.origins,
    credentials: true,
    methods: ['GET', 'POST', 'PATCH'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'X-Device-Id',
      'X-Auction-Client',
    ],
  });
  app.enableShutdownHooks();
  const config = new DocumentBuilder()
    .setTitle('GiddyDeal API')
    .setVersion('0.0.0')
    .addBearerAuth()
    .build();
  if (auth.local || process.env.NODE_ENV !== 'production')
    SwaggerModule.setup('docs', app, SwaggerModule.createDocument(app, config));
  return app;
}
