export interface BrowserPolicyOptions {
  production: boolean;
  apiUrl: string;
  realtimeUrl: string;
  /** Error reports go to this address's host. */
  sentryDsn?: string;
  /** Staff upload lot photos straight to storage. */
  uploads?: boolean;
  /** The contact form's robot check. */
  turnstile?: boolean;
}
export function browserPolicy(options: BrowserPolicyOptions): string;
export function browserPolicyHeaders(options: BrowserPolicyOptions): {
  source: string;
  headers: { key: string; value: string }[];
};
