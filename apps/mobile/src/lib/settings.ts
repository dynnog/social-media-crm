import { useSyncExternalStore } from 'react';
import { Platform } from 'react-native';
import { readSecure, writeSecure } from './storage';

export interface Settings {
  /** Where the API is, such as `http://192.168.1.20:4000`. */
  baseUrl: string;
  /** The `MOBILE_API_TOKEN` of the API. `null` if it needs none. */
  token: string | null;
  /** Off until the user turns them on, because only then may the app ask for permission. */
  notificationsEnabled: boolean;
}

/** The address the app was built with, or what each simulator calls the computer it runs on. */
export const DEFAULT_BASE_URL =
  process.env.EXPO_PUBLIC_API_URL?.replace(/\/+$/, '') ||
  (Platform.OS === 'android' ? 'http://10.0.2.2:4000' : 'http://localhost:4000');

const KEYS = {
  baseUrl: 'api-base-url',
  token: 'mobile-api-token',
  notificationsEnabled: 'notifications-enabled',
} as const;

let settings: Settings = { baseUrl: DEFAULT_BASE_URL, token: null, notificationsEnabled: false };
const listeners = new Set<() => void>();

function update(change: Partial<Settings>): void {
  settings = { ...settings, ...change };
  for (const listener of listeners) listener();
}

export const getSettings = (): Settings => settings;

export const useSettings = (): Settings =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSettings,
    getSettings,
  );

/**
 * The address of an API in the one form used here, or `null` if it is not one. `http://` can
 * be left out. A path is refused rather than dropped, because it is probably a mistake.
 */
export function normalizeBaseUrl(text: string): string | null {
  const trimmed = text.trim();
  if (trimmed === '') return DEFAULT_BASE_URL;
  const address = /^[a-z][a-z\d+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  if (/[\s\\@?#]/.test(address) || !URL.canParse(address)) return null;
  const { protocol, host, pathname } = new URL(address);
  if ((protocol !== 'http:' && protocol !== 'https:') || host === '' || pathname !== '/') return null;
  return `${protocol}//${host}`;
}

/** Call before the first request. */
export async function loadSettings(): Promise<void> {
  const [baseUrl, token, notifications] = await Promise.all([
    readSecure(KEYS.baseUrl),
    readSecure(KEYS.token),
    readSecure(KEYS.notificationsEnabled),
  ]);
  update({
    baseUrl: (baseUrl && normalizeBaseUrl(baseUrl)) || DEFAULT_BASE_URL,
    token,
    notificationsEnabled: notifications === 'true',
  });
}

/** Applies at once. Returns whether it is also stored for the next time. */
export async function saveConnection(connection: Pick<Settings, 'baseUrl' | 'token'>): Promise<boolean> {
  update(connection);
  const saved = await Promise.all([
    writeSecure(KEYS.baseUrl, connection.baseUrl),
    writeSecure(KEYS.token, connection.token),
  ]);
  return saved.every(Boolean);
}

export async function saveNotificationsEnabled(notificationsEnabled: boolean): Promise<void> {
  update({ notificationsEnabled });
  await writeSecure(KEYS.notificationsEnabled, notificationsEnabled ? 'true' : null);
}
