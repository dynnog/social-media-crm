import { randomUUID } from 'node:crypto';

// The parts of a phone that tests do without. Each test file can look at what they got.
const mockSecureStore = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
  getItemAsync: jest.fn(async (key: string) => mockSecureStore.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => void mockSecureStore.set(key, value)),
  deleteItemAsync: jest.fn(async (key: string) => void mockSecureStore.delete(key)),
}));
const mockRandomUUID = randomUUID;
jest.mock('expo-crypto', () => ({ randomUUID: jest.fn(() => mockRandomUUID()) }));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(async () => true) }));
jest.mock('expo-notifications', () => ({
  AndroidImportance: { DEFAULT: 5 },
  setNotificationChannelAsync: jest.fn(async () => null),
  getPermissionsAsync: jest.fn(async () => ({ granted: true })),
  requestPermissionsAsync: jest.fn(async () => ({ granted: true })),
  setNotificationHandler: jest.fn(),
  scheduleNotificationAsync: jest.fn(async () => 'id'),
}));
// Loads a font after it is shown, which tests would have to wait for.
jest.mock('@expo/vector-icons/Ionicons', () => () => null);
// A switch tells its native view to go back if the app did not accept a change. The views of
// React Native's test renderer take no such commands, and it logs an error for each one.
jest.mock('react-native/Libraries/Components/Switch/SwitchNativeComponent', () => ({
  __esModule: true,
  ...jest.requireActual<object>('react-native/Libraries/Components/Switch/SwitchNativeComponent'),
  Commands: { setValue: () => {} },
}));

afterEach(() => {
  mockSecureStore.clear();
  jest.clearAllMocks();
  jest.restoreAllMocks();
});
