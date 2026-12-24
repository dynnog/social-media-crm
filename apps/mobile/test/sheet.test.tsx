import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import { DeviceEventEmitter, Platform, StyleSheet, Text } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { Sheet } from '../src/components/sheet';
import { Select } from '../src/components/ui';

const SCREEN = { x: 0, y: 0, width: 400, height: 900 };
const STATUS_BAR = 50;
const KEYBOARD = 340;

const inApp = (children: ReactNode) => (
  <SafeAreaProvider
    initialMetrics={{ frame: SCREEN, insets: { top: STATUS_BAR, bottom: 24, left: 0, right: 0 } }}
  >
    {children}
  </SafeAreaProvider>
);
type Host = NonNullable<ReturnType<typeof screen.getByText>['parent']>;
/** The closest one around the text that `matches`. */
function around(text: string, matches: (element: Host) => boolean): Host {
  let element = screen.getByText(text).parent;
  while (element && !matches(element)) element = element.parent;
  if (!element) throw new Error(`Nothing like that around "${text}"`);
  return element;
}
const isModal = ({ type }: Host) => /Modal/.test(type);

describe.each([
  // Android makes the window smaller by itself, so it must not be done twice. That left no
  // room for the comments.
  ['android', 'keyboardDidShow', STATUS_BAR, undefined],
  // The sheet begins below the status bar, and the keyboard covers the rest.
  ['ios', 'keyboardWillShow', 0, KEYBOARD],
] as const)('a sheet on %s', (os, keyboardEvent, paddingTop, paddingBottom) => {
  beforeEach(() => void jest.replaceProperty(Platform, 'OS', os));

  it('makes room for the status bar and the keyboard once', async () => {
    await render(
      inApp(
        <Sheet title="Comments" onClose={() => {}} footer={<Text>Send</Text>}>
          <Text>First comment</Text>
        </Sheet>,
      ),
    );
    // Without these, Android puts the sheet below the status bar, which `paddingTop` is for.
    expect(around('Comments', isModal).props).toMatchObject({
      statusBarTranslucent: true,
      navigationBarTranslucent: true,
    });
    const page = () =>
      around('Comments', ({ props }) => StyleSheet.flatten(props['style'])?.paddingTop !== undefined);
    expect(StyleSheet.flatten(page().props['style'])).toMatchObject({ flex: 1, paddingTop });

    await fireEvent(page(), 'layout', { nativeEvent: { layout: SCREEN }, persist() {} });
    const keyboard = { screenX: 0, screenY: 900 - KEYBOARD, width: 400, height: KEYBOARD };
    await act(async () => {
      DeviceEventEmitter.emit(keyboardEvent, { duration: 0, easing: 'keyboard', endCoordinates: keyboard });
    });
    expect(StyleSheet.flatten(page().props['style']).paddingBottom || undefined).toBe(paddingBottom);
  });
});

it('opens a list of options over the whole Android screen', async () => {
  await render(
    inApp(<Select label="Stage" value="a" options={[{ value: 'a', label: 'Peer' }]} onChange={() => {}} />),
  );
  await fireEvent.press(screen.getByRole('button', { name: 'Stage: Peer' }));
  expect(around('Stage', isModal).props).toMatchObject({
    statusBarTranslucent: true,
    navigationBarTranslucent: true,
  });
});
