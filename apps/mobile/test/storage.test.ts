import * as SecureStore from 'expo-secure-store';
import { readSecureJson, writeSecureJson } from '../src/lib/storage';

const KEY = 'ura-session';
const long = JSON.stringify({ token: 'x'.repeat(5_000), name: 'Zoë 👩‍👩‍👧', line: 'a\nb' });
const set = jest.mocked(SecureStore.setItemAsync);
const remove = jest.mocked(SecureStore.deleteItemAsync);
const stored = async () => {
  const keys = new Set(set.mock.calls.map(([key]) => key));
  const values = await Promise.all([...keys].map(async (key) => [key, await SecureStore.getItemAsync(key)] as const));
  return values.filter(([, value]) => value !== null).map(([key]) => key).sort();
};

it('keeps a long value in pieces that every phone takes, only on this device', async () => {
  expect(await readSecureJson(KEY)).toBeNull();
  expect(await writeSecureJson(KEY, long)).toBe(true);
  expect(JSON.parse((await readSecureJson(KEY)) ?? '')).toEqual(JSON.parse(long));
  expect(set.mock.calls.length).toBeGreaterThan(3);
  for (const [, value, options] of set.mock.calls) {
    expect(new TextEncoder().encode(value).length).toBeLessThanOrEqual(1_800);
    expect(options).toEqual({ keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
  }
});

it('leaves nothing of the value before, or of one that was removed', async () => {
  await writeSecureJson(KEY, long);
  await writeSecureJson(KEY, '{"a":1}');
  expect(await stored()).toEqual([KEY, `${KEY}.2.0`]);
  expect(await readSecureJson(KEY)).toBe('{"a":1}');
  await writeSecureJson(KEY, null);
  expect(await stored()).toEqual([]);
  expect(await readSecureJson(KEY)).toBeNull();
});

it('still has the value before if saving the next one fails halfway', async () => {
  await writeSecureJson(KEY, long);
  // Every write of the next one in turn.
  for (let failing = 0; failing < 4; failing += 1) {
    let count = 0;
    const real = set.getMockImplementation();
    set.mockImplementation(async (...args) => {
      if (count++ === failing) throw new Error('The keychain is locked');
      await real?.(...args);
    });
    expect(await writeSecureJson(KEY, long.replace('x', 'y'))).toBe(false);
    set.mockImplementation(real);
    expect(JSON.parse((await readSecureJson(KEY)) ?? '')).toEqual(JSON.parse(long));
  }
});

it('has nothing rather than half of it', async () => {
  await writeSecureJson(KEY, long);
  await SecureStore.deleteItemAsync(`${KEY}.1.1`);
  expect(await readSecureJson(KEY)).toBeNull();
  await SecureStore.setItemAsync(KEY, 'something else');
  expect(await readSecureJson(KEY)).toBeNull();
  expect(remove).toHaveBeenCalled();
});
