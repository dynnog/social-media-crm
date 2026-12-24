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

/** Phones may refuse larger entries. In characters, all of which take one byte here. */
const PIECE_LENGTH = 1_800;
/** Which pieces belong to a value: a number that changes with each one, and how many there are. */
const HEADER = /^(\d+):(\d+)$/;
const pieceKey = (key: string, version: string | number, index: number) =>
  `${key}.${version}.${index}`;

const readHeader = async (key: string) => {
  const [, version, count] = HEADER.exec((await readSecure(key)) ?? '') ?? [];
  return version && count ? { version, count: Number(count) } : null;
};

/** For JSON that can be longer than one entry may be. `null` if any part of it is missing. */
export async function readSecureJson(key: string): Promise<string | null> {
  const header = await readHeader(key);
  if (!header) return null;
  const pieces = await Promise.all(
    Array.from({ length: header.count }, (_, index) =>
      readSecure(pieceKey(key, header.version, index)),
    ),
  );
  return pieces.every((piece) => piece !== null) ? pieces.join('') : null;
}

/**
 * The value counts once its header is there, which is written last. So if the phone stops in
 * between, the one before is still complete. `null` removes it.
 */
export async function writeSecureJson(key: string, json: string | null): Promise<boolean> {
  const before = await readHeader(key);
  let isSaved: boolean;
  if (json === null) {
    isSaved = await writeSecure(key, null);
  } else {
    // JSON can write every character with ASCII, so that a piece is as long as it looks.
    const text = json.replace(
      /[^\x20-\x7e]/g,
      (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`,
    );
    const version = (Number(before?.version ?? 0) + 1) % 1_000_000;
    const count = Math.ceil(text.length / PIECE_LENGTH);
    const saved = await Promise.all(
      Array.from({ length: count }, (_, index) =>
        writeSecure(
          pieceKey(key, version, index),
          text.slice(index * PIECE_LENGTH, (index + 1) * PIECE_LENGTH),
        ),
      ),
    );
    isSaved = saved.every(Boolean) && (await writeSecure(key, `${version}:${count}`));
  }
  if (before && isSaved) {
    await Promise.all(
      Array.from({ length: before.count }, (_, index) =>
        writeSecure(pieceKey(key, before.version, index), null),
      ),
    );
  }
  return isSaved;
}
