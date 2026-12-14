import type { ExpoConfig, ConfigContext } from 'expo/config';
import { validateBuildEndpoints } from './lib/build-endpoints.cjs';
import { googleServicesFileFor } from './lib/google-services.cjs';
import launchTheme from './assets/launch-theme.json';

const androidPackage = 'ng.giddydeal.app';
const defaultProjectId = 'c7cb2c0d-fa52-46ec-8b08-d51cdd25ac63';
export default ({ config }: ConfigContext): ExpoConfig => {
  // Builds and over-the-air updates (scripts/mobile-update.mjs sets the
  // channel) both need public HTTPS endpoints, never a local address.
  validateBuildEndpoints(
    process.env.EAS_BUILD_PROFILE ?? process.env.GIDDYDEAL_UPDATE_CHANNEL,
    process.env,
  );
  const projectId = process.env.EXPO_PUBLIC_EAS_PROJECT_ID || defaultProjectId;
  const googleServicesFile = googleServicesFileFor(
    process.env.EAS_BUILD_PROFILE,
    process.env.GOOGLE_SERVICES_JSON,
    androidPackage,
  );
  return {
    ...config,
    name: 'GiddyDeal',
    slug: 'lotvanta',
    owner: 'binsalith',
    scheme: ['giddydeal', 'auction-ng'],
    icon: './assets/giddydeal-icon.png',
    backgroundColor: launchTheme.backgroundColor,
    plugins: [
      'expo-router',
      'expo-font',
      'expo-secure-store',
      'expo-notifications',
      'expo-image-picker',
      // Native crash reporting and source map upload (Sentry, 2026-12-14).
      // Uploads need SENTRY_AUTH_TOKEN as an EAS secret; without it the
      // build still succeeds (SENTRY_ALLOW_FAILURE in eas.json).
      [
        '@sentry/react-native/expo',
        {
          url: 'https://de.sentry.io/',
          organization: process.env.SENTRY_ORG,
          project: process.env.SENTRY_PROJECT || 'giddydeal-app',
        },
      ],
      [
        'expo-splash-screen',
        {
          ...launchTheme,
          image: './assets/launch-icon.png',
          imageWidth: 160,
          resizeMode: 'contain',
        },
      ],
    ],
    ios: { ...config.ios, bundleIdentifier: androidPackage },
    android: {
      ...config.android,
      ...(googleServicesFile ? { googleServicesFile } : {}),
      package: androidPackage,
      softwareKeyboardLayoutMode: 'resize',
    },
    extra: {
      ...config.extra,
      eas: { projectId },
    },
    // Over-the-air updates (owner-approved 2026-11-29): screens and app code
    // update without a new APK. An update only reaches installs with the same
    // app version, so anything native (permissions, native packages, SDK,
    // icon or splash) needs a version bump and a new build.
    runtimeVersion: { policy: 'appVersion' },
    updates: {
      url: `https://u.expo.dev/${projectId}`,
      // Check on launch without delaying it; a new update applies next launch.
      checkAutomatically: 'ON_LOAD',
      fallbackToCacheTimeout: 0,
    },
  };
};
