import {
  STAFF_CONFIRM_REQUIRED,
  STAFF_TWO_STEP_SETUP,
} from '@auction-ng/shared/staff-policy';

// The server refuses a sensitive staff action until the person confirms it's
// them. The refusal comes before anything is done, so once they confirm the
// same request is sent again. This sits under every API client on the page:
// none of them has to know which actions are sensitive.

type Options = {
  apiUrl: string;
  /** Opens "Confirm it's you"; resolves true once confirmed. */
  confirm: () => Promise<boolean>;
  /** Two-step sign-in became required while the page was open. */
  setup: () => void;
  /** The current token: it may have been renewed while the box was open. */
  accessToken: () => string | undefined;
};

/** A request that timed out waiting for the person gets fresh time. */
function freshSignal(signal: AbortSignal | null | undefined) {
  if (!signal) return undefined;
  const cancelled =
    signal.aborted && (signal.reason as Error)?.name !== 'TimeoutError';
  return cancelled ? signal : AbortSignal.timeout(30_000);
}

export function confirmingFetch(
  original: typeof fetch,
  options: Options,
): typeof fetch {
  const origin = new URL(options.apiUrl).origin;
  // Several refusals at once share one box.
  let pending: Promise<boolean> | undefined;
  return async (input, init) => {
    const response = await original(input, init);
    if (response.status !== 403 || input instanceof Request) return response;
    const url = new URL(String(input), window.location.href);
    if (url.origin !== origin) return response;
    const code = await response
      .clone()
      .json()
      .then((body: { code?: unknown }) => body.code)
      .catch(() => undefined);
    if (code === STAFF_TWO_STEP_SETUP) options.setup();
    if (code !== STAFF_CONFIRM_REQUIRED) return response;
    pending ??= options.confirm().finally(() => {
      pending = undefined;
    });
    if (!(await pending)) return response;
    const headers = new Headers(init?.headers);
    const token = options.accessToken();
    if (token && headers.has('Authorization'))
      headers.set('Authorization', `Bearer ${token}`);
    return original(input, {
      ...init,
      headers,
      signal: freshSignal(init?.signal),
    });
  };
}

/** Puts the check under this page's requests; returns how to take it out. */
export function installStaffConfirm(options: Options) {
  const original = window.fetch;
  const wrapped = confirmingFetch(original.bind(window), options);
  window.fetch = wrapped;
  return () => {
    if (window.fetch === wrapped) window.fetch = original;
  };
}
