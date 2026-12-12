import { isIP } from 'node:net';

// A plain name for a staff sign-in's device, such as "Chrome on Windows".
// Only browser and system are kept; the full user-agent string is not stored.
const browsers: [RegExp, string][] = [
  [/\bEdg(?:e|A|iOS)?\//, 'Edge'],
  [/\bOPR\/|\bOpera\b/, 'Opera'],
  [/\bSamsungBrowser\//, 'Samsung Internet'],
  [/\bFirefox\/|\bFxiOS\//, 'Firefox'],
  [/\bChrome\/|\bCriOS\//, 'Chrome'],
  [/\bSafari\//, 'Safari'],
];
const systems: [RegExp, string][] = [
  [/\bAndroid\b/, 'Android'],
  [/\biPhone\b|\biPad\b|\biPod\b/, 'iOS'],
  [/\bWindows\b/, 'Windows'],
  [/\bMac OS X\b|\bMacintosh\b/, 'macOS'],
  [/\bCrOS\b/, 'ChromeOS'],
  [/\bLinux\b/, 'Linux'],
];

export function staffDeviceLabel(userAgent: string | undefined) {
  const agent = (userAgent ?? '').slice(0, 512);
  const browser = browsers.find(([pattern]) => pattern.test(agent))?.[1];
  const system = systems.find(([pattern]) => pattern.test(agent))?.[1];
  if (browser && system) return `${browser} on ${system}`;
  return browser ?? system ?? 'Unknown device';
}

/** 102.89.34.7 → 102.89.x.x; IPv6 keeps the first two groups. */
export function maskStaffIp(ip: string | undefined) {
  const value = (ip ?? '').trim().replace(/^::ffff:/i, '');
  if (isIP(value) === 4) {
    const [a, b] = value.split('.');
    return `${a}.${b}.x.x`;
  }
  if (isIP(value) === 6) {
    const [a = '0', b = '0'] = value.split(':');
    return `${a || '0'}:${b || '0'}:x:x`;
  }
  return 'Unknown address';
}
