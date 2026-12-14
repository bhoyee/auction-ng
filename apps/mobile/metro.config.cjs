const { getSentryExpoConfig } = require('@sentry/react-native/metro');

// Expo's default config plus debug IDs, so Sentry matches crash reports to
// the uploaded source maps (2026-12-14). Expo discovers pnpm workspaces and
// isolated dependencies automatically.
const config = getSentryExpoConfig(__dirname);
// Keep native exports and local previews within a small shared-machine budget.
config.maxWorkers = 2;
// Local tools/caches and server build output are not mobile source. Crawling
// them makes Windows exports needlessly slow in this large workspace.
config.resolver.blockList = [
  /[\\/]\.tools[\\/]/,
  /[\\/]\.git[\\/]/,
  /[\\/]\.next[\\/]/,
  /[\\/]apps[\\/]mobile[\\/]dist[\\/]/,
  /[\\/]apps[\\/]api[\\/]src[\\/]generated[\\/]/,
];
module.exports = config;
