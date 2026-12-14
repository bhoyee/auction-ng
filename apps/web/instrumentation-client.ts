import { listenForClientErrors } from './lib/error-reporting';

// Tiny: Sentry itself is downloaded only after an error (lib/error-reporting).
listenForClientErrors();
