import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { KeyboardAvoidingView, Modal, Platform, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useColors } from '../lib/theme';
import { ReturnPromptBanner } from './return-prompt-banner';
import { Button, styles, Txt } from './ui';

/** Everything that covers the screen, the topmost last. Only that one shows the banner. */
let layers: readonly symbol[] = [];
const listeners = new Set<() => void>();
function setLayers(next: readonly symbol[]): void {
  layers = next;
  for (const listener of listeners) listener();
}

/** The question after a visit elsewhere. Without it on top, an open sheet would hide it. */
export function BannerSlot() {
  const [layer] = useState(() => Symbol('layer'));
  const top = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    () => layers.at(-1),
    () => undefined,
  );
  useEffect(() => {
    setLayers([...layers, layer]);
    return () => setLayers(layers.filter((other) => other !== layer));
  }, [layer]);
  return top === layer ? <ReturnPromptBanner /> : null;
}

/** A page of its own that slides over the current one. Render it only while it is open. */
export function Sheet({
  title,
  onClose,
  header,
  footer,
  children,
  scrolls = true,
}: {
  title: string;
  onClose: () => void;
  header?: ReactNode;
  /** Stays in view, above the keyboard. */
  footer?: ReactNode;
  children: ReactNode;
  /** Turn off if the content is a list, which scrolls by itself. */
  scrolls?: boolean;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  return (
    <Modal
      visible
      animationType="slide"
      presentationStyle="pageSheet"
      // The whole screen on Android. Otherwise the insets below, and the room for the keyboard,
      // would be left free twice.
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={onClose}
    >
      <KeyboardAvoidingView
        // Android already makes the sheet smaller for the keyboard. Doing it again would leave
        // no room for the comments.
        enabled={Platform.OS === 'ios'}
        behavior="padding"
        style={[
          styles.fill,
          // On iOS the sheet begins below the status bar.
          { backgroundColor: colors.canvas, paddingTop: Platform.OS === 'ios' ? 0 : insets.top },
        ]}
      >
        <View style={[styles.sheetHeader, { borderColor: colors.line, backgroundColor: colors.surface }]}>
          <View style={styles.between}>
            <Txt size="title" bold accessibilityRole="header" style={styles.shrink}>
              {title}
            </Txt>
            <Button label="Close" onPress={onClose} />
          </View>
          {header}
        </View>
        <BannerSlot />
        {scrolls ? (
          <ScrollView
            style={styles.fill}
            contentContainerStyle={styles.content}
            keyboardShouldPersistTaps="handled"
          >
            {children}
          </ScrollView>
        ) : (
          <View style={styles.fill}>{children}</View>
        )}
        <View
          style={[
            footer ? styles.sheetFooter : null,
            { borderColor: colors.line, backgroundColor: colors.surface, paddingBottom: insets.bottom + (footer ? 12 : 0) },
          ]}
        >
          {footer}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}
