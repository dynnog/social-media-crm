import * as SecureStore from 'expo-secure-store';

/** Everything goes into the keychain or keystore of the phone, and into no backup of it. */
const OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

/** `null` if there is nothing, or no secure storage, as in a browser. */
export async function readSecure(key: string): Promise<string | null> {
  try {
    return await SecureStore.getItemAsync(key, OPTIONS);
  } catch {
    return null;
  }
}

/** `null` removes it. Returns whether that worked. There is no less secure fallback. */
export async function writeSecure(key: string, value: string | null): Promise<boolean> {
  try {
    if (value === null) await SecureStore.deleteItemAsync(key, OPTIONS);
    else await SecureStore.setItemAsync(key, value, OPTIONS);
    return true;
  } catch {
    return false;
  }
}
