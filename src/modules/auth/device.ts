/**
 * RP1-308 browser, OS and device type read from a User-Agent header (no outside service, no library). Good enough
 * for a login history: common browsers and systems; anything else is "Other". A browser cannot tell the MAC
 * address, serial number or device name.
 */
export interface Device {
  browser: string | null;
  os: string | null;
  deviceType: 'DESKTOP' | 'MOBILE' | 'TABLET' | 'OTHER';
}

const version = (ua: string, re: RegExp) => {
  const m = re.exec(ua);
  return m?.[1] ? m[1].replace(/_/g, '.').split('.').slice(0, 2).join('.') : '';
};
const named = (name: string, v: string) => (v ? `${name} ${v}` : name);

function browserOf(ua: string): string | null {
  const rules: [string, RegExp][] = [
    ['Edge', /Edg(?:e|A|iOS)?\/([\d.]+)/],
    ['Opera', /(?:OPR|Opera)\/([\d.]+)/],
    ['Samsung Internet', /SamsungBrowser\/([\d.]+)/],
    ['UC Browser', /UCBrowser\/([\d.]+)/],
    ['Firefox', /(?:Firefox|FxiOS)\/([\d.]+)/],
    ['Chrome', /(?:Chrome|CriOS)\/([\d.]+)/],
    ['Safari', /Version\/([\d.]+).*Safari\//],
  ];
  for (const [name, re] of rules) if (re.test(ua)) return named(name, version(ua, re));
  if (/curl\//i.test(ua)) return named('curl', version(ua, /curl\/([\d.]+)/i));
  if (/python|okhttp|axios|node-fetch|postman/i.test(ua))
    return /(python|okhttp|axios|node-fetch|postman)/i.exec(ua)?.[1] ?? 'Other';
  return null;
}

function osOf(ua: string): string | null {
  if (/Windows NT 10/.test(ua)) return 'Windows 10/11';
  if (/Windows NT 6\.3/.test(ua)) return 'Windows 8.1';
  if (/Windows NT 6\.1/.test(ua)) return 'Windows 7';
  if (/Windows/.test(ua)) return 'Windows';
  if (/Android/.test(ua)) return named('Android', version(ua, /Android ([\d.]+)/));
  if (/iPhone|iPad|iPod/.test(ua))
    return named(/iPad/.test(ua) ? 'iPadOS' : 'iOS', version(ua, /OS ([\d_]+)/));
  if (/Mac OS X/.test(ua)) return named('macOS', version(ua, /Mac OS X ([\d_.]+)/));
  if (/CrOS/.test(ua)) return 'ChromeOS';
  if (/Linux/.test(ua)) return 'Linux';
  return null;
}

function typeOf(ua: string): Device['deviceType'] {
  if (/iPad|Tablet|SM-T|Tab\b/.test(ua) || (/Android/.test(ua) && !/Mobile/.test(ua))) return 'TABLET';
  if (/Mobi|iPhone|iPod|Android.*Mobile|Windows Phone/.test(ua)) return 'MOBILE';
  if (/Windows|Macintosh|Mac OS X|X11|Linux|CrOS/.test(ua)) return 'DESKTOP';
  return 'OTHER';
}

export function deviceOf(userAgent: string | undefined | null): Device {
  const ua = (userAgent ?? '').slice(0, 500);
  if (!ua) return { browser: null, os: null, deviceType: 'OTHER' };
  return { browser: browserOf(ua), os: osOf(ua), deviceType: typeOf(ua) };
}

export const DEVICE_TYPES = [
  { value: 'DESKTOP', label: 'Desktop' },
  { value: 'MOBILE', label: 'Mobile' },
  { value: 'TABLET', label: 'Tablet' },
  { value: 'OTHER', label: 'Other' },
];
