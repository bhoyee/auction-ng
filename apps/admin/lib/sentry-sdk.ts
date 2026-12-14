// Only what error reporting uses, so the lazily loaded chunk stays small
// (named imports let the bundler drop tracing, replay and the rest).
export {
  init,
  captureException,
  dedupeIntegration,
  linkedErrorsIntegration,
  httpContextIntegration,
} from '@sentry/nextjs';
