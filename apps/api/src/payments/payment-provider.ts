import type {
  VirtualAccountInput,
  PageInput,
  PaymentBankPage,
} from '@auction-ng/shared';

// Only a known account-level rejection; never include raw provider messages or PII.
export class PayoutSetupError extends Error {
  constructor() {
    super('Payment provider transfer access requires account setup.');
    this.name = 'PayoutSetupError';
  }
}

export type VerifiedTransfer = {
  reference: string;
  customerCode: string;
  amountKobo: number;
  feeKobo: number | null;
  currency: string;
  domain: string;
  status: string;
  channel: string;
  customerEmail?: string;
  cardCountry?: string;
};
export type ProviderAccount = {
  customerCode: string;
  bankName: string;
  accountNumber: string;
  identified: boolean;
};
export interface PaymentProvider {
  resolvePayoutAccount?(
    bankCode: string,
    accountNumber: string,
  ): Promise<{ accountName: string; bankName: string }>;
  payoutCustomer?(
    email: string,
    firstName: string,
    lastName: string,
  ): Promise<string>;
  validatePayoutCustomer?(
    customerCode: string,
    input: {
      bankCode: string;
      accountNumber: string;
      bvn: string;
      firstName: string;
      lastName: string;
    },
  ): Promise<void>;
  verifyPayoutCustomer?(customerCode: string, email: string): Promise<boolean>;
  payoutRecipient?(input: {
    bankCode: string;
    accountNumber: string;
    accountName: string;
  }): Promise<string>;
  sendPayout?(input: {
    reference: string;
    recipientCode: string;
    amountKobo: number;
  }): Promise<void>;
  verifyPayout?(reference: string): Promise<{
    reference: string;
    recipientCode: string;
    amountKobo: number;
    feeKobo: number;
    currency: string;
    domain: string;
    status: string;
    /** Paystack's plain reason when a transfer failed, if it gives one. */
    failureReason?: string | null;
  } | null>;
  /** NGN available in our Paystack balance for transfers, in kobo. */
  payoutBalance?(): Promise<number>;
  listBanks?(input: PageInput): Promise<PaymentBankPage>;
  initializeCard(input: {
    callbackUrl?: string;
    /** Where Paystack's Cancel button sends the buyer. */
    cancelUrl?: string;
    channel?: 'card' | 'bank_transfer';
    email: string;
    reference: string;
    amountKobo: number;
  }): Promise<{ authorizationUrl: string }>;
  verifySignature(raw: Buffer, signature: string): boolean;
  assignAccount(input: VirtualAccountInput & { email: string }): Promise<void>;
  getAccount(email: string): Promise<ProviderAccount | null>;
  verifyTransfer(reference: string): Promise<VerifiedTransfer>;
  listTransfers(from: Date, to: Date): Promise<string[]>;
  /** Null when the provider has no payment with this reference. */
  findTransfer?(reference: string): Promise<VerifiedTransfer | null>;
  /** Withdrawal transfer references created in [from, to). */
  listPayouts?(from: Date, to: Date): Promise<string[]>;
  /**
   * Reconciliation (2026-12-05): send a payment back to whoever paid it, for
   * money that reached a top-up account no wallet owns any more.
   */
  refundPayment?(input: {
    reference: string;
    note: string;
  }): Promise<ProviderRefund>;
  getRefund?(id: string): Promise<ProviderRefund | null>;
  /** Refunds already made for a payment, to recover from a lost answer. */
  findRefunds?(reference: string): Promise<ProviderRefund[]>;
}
export type ProviderRefund = {
  id: string;
  /** pending, processing, needs_attention, processed or failed. */
  status: string;
  amountKobo: number;
};
