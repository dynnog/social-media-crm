import type { ReactNode, Ref } from 'react';
import { useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type StyleProp,
  type TextInputInstance,
  type TextInputProps,
  type TextProps,
  type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useColors, type Colors } from '../lib/theme';

const SIZES = { small: 12, body: 15, title: 17, heading: 22 } as const;

export function Txt({
  size = 'body',
  tone = 'ink',
  bold = false,
  style,
  ...props
}: TextProps & { size?: keyof typeof SIZES; tone?: keyof Colors; bold?: boolean }) {
  const colors = useColors();
  const fontSize = SIZES[size];
  return (
    <Text
      style={[
        { color: colors[tone], fontSize, lineHeight: fontSize * 1.4 },
        bold && { fontWeight: '600' },
        style,
      ]}
      {...props}
    />
  );
}

/** Things next to each other, on more than one line if there is no room. */
export function Row({ style, children }: { style?: StyleProp<ViewStyle>; children: ReactNode }) {
  return <View style={[styles.row, style]}>{children}</View>;
}

export function Card({ label, children }: { label?: string; children: ReactNode }) {
  const colors = useColors();
  return (
    <View
      accessibilityLabel={label}
      style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.line }]}
    >
      {children}
    </View>
  );
}

interface ButtonProps {
  label: string;
  /** What a screen reader says, where the label is not enough by itself. */
  spokenLabel?: string;
  variant?: 'primary' | 'secondary' | 'text';
  disabled?: boolean;
  onPress: () => void;
}

export function Button({ label, spokenLabel, variant = 'secondary', disabled = false, onPress }: ButtonProps) {
  const colors = useColors();
  const look = {
    primary: [styles.button, { backgroundColor: colors.accent, borderColor: colors.accent }],
    secondary: [styles.button, { backgroundColor: colors.surface, borderColor: colors.line }],
    text: [styles.textButton],
  }[variant];
  const tone = ({ primary: 'onAccent', secondary: 'ink', text: 'accent' } as const)[variant];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={spokenLabel ?? label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      hitSlop={variant === 'text' ? 8 : 0}
      onPress={onPress}
      style={({ pressed }) => [look, (disabled || pressed) && { opacity: 0.5 }]}
    >
      <Txt bold tone={tone}>
        {label}
      </Txt>
    </Pressable>
  );
}

/** One choice in a row of filters or options. */
export function Pill({
  label,
  spokenLabel,
  active,
  onPress,
}: {
  label: string;
  spokenLabel?: string;
  active: boolean;
  onPress: () => void;
}) {
  const colors = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={spokenLabel ?? label}
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={[
        styles.pill,
        active
          ? { backgroundColor: colors.accent, borderColor: colors.accent }
          : { backgroundColor: colors.surface, borderColor: colors.line },
      ]}
    >
      <Txt bold tone={active ? 'onAccent' : 'muted'} style={styles.pillText}>
        {label}
      </Txt>
    </Pressable>
  );
}

/** A small label that cannot be pressed. */
export function Badge({ label, tone = 'muted' }: { label: string; tone?: keyof Colors }) {
  const colors = useColors();
  return (
    <View style={[styles.badge, { borderColor: tone === 'muted' ? colors.line : colors[tone] }]}>
      <Txt size="small" bold tone={tone} numberOfLines={1}>
        {label}
      </Txt>
    </View>
  );
}

export function Field({
  label,
  isInvalid = false,
  inputRef,
  style,
  ...props
}: TextInputProps & { label: string; isInvalid?: boolean; inputRef?: Ref<TextInputInstance> }) {
  const colors = useColors();
  return (
    <TextInput
      ref={inputRef}
      accessibilityLabel={label}
      placeholderTextColor={colors.muted}
      style={[
        styles.field,
        {
          color: colors.ink,
          backgroundColor: colors.canvas,
          borderColor: isInvalid ? colors.danger : colors.line,
          opacity: props.editable === false ? 0.6 : 1,
        },
        props.multiline && styles.multiline,
        style,
      ]}
      {...props}
    />
  );
}

/** Something that went wrong, or that the user should know at once. */
export function Notice({ tone = 'danger', children }: { tone?: 'danger' | 'accent'; children: ReactNode }) {
  const colors = useColors();
  return (
    <View
      accessibilityRole="alert"
      style={[styles.notice, { borderColor: colors[tone], backgroundColor: colors.surface }]}
    >
      {children}
    </View>
  );
}

export function ErrorState({
  title,
  error,
  onRetry,
}: {
  title: string;
  error: Error | null;
  /** Left out if trying again cannot help. */
  onRetry?: (() => void) | undefined;
}) {
  return (
    <Notice>
      <Txt bold>{title}</Txt>
      {error && <Txt tone="muted">{error.message}</Txt>}
      {onRetry && <Button label="Try again" onPress={onRetry} />}
    </Notice>
  );
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <Card>
      <Txt bold>{title}</Txt>
      {children}
    </Card>
  );
}

export function Loading({ label }: { label: string }) {
  const colors = useColors();
  return (
    <View style={styles.loading}>
      <ActivityIndicator accessibilityLabel={label} color={colors.accent} />
    </View>
  );
}

/** Shows what is chosen, and lets the user choose something else from a list. */
export function Select<Value extends string>({
  label,
  value,
  options,
  disabled = false,
  onChange,
}: {
  label: string;
  value: Value | null;
  options: readonly { value: Value; label: string }[];
  disabled?: boolean;
  onChange: (value: Value) => void;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const [isOpen, setIsOpen] = useState(false);
  const chosen = options.find((option) => option.value === value)?.label ?? 'Choose';
  return (
    <>
      <Button
        label={`${chosen} ▾`}
        spokenLabel={`${label}: ${chosen}`}
        disabled={disabled}
        onPress={() => setIsOpen(true)}
      />
      {isOpen && (
        <Modal
          visible
          transparent
          animationType="fade"
          // The whole screen on Android, as in `Sheet`.
          statusBarTranslucent
          navigationBarTranslucent
          onRequestClose={() => setIsOpen(false)}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Cancel"
            style={[StyleSheet.absoluteFill, styles.backdrop]}
            onPress={() => setIsOpen(false)}
          />
          <View
            style={[styles.options, { backgroundColor: colors.surface, paddingBottom: insets.bottom + 16 }]}
          >
            <Txt bold accessibilityRole="header">
              {label}
            </Txt>
            <ScrollView>
              {options.map((option) => (
                <Pressable
                  key={option.value}
                  accessibilityRole="button"
                  accessibilityLabel={option.label}
                  accessibilityState={{ selected: option.value === value }}
                  onPress={() => {
                    setIsOpen(false);
                    if (option.value !== value) onChange(option.value);
                  }}
                  style={[styles.option, { borderColor: colors.line }]}
                >
                  <Txt bold={option.value === value} tone={option.value === value ? 'accent' : 'ink'}>
                    {option.label}
                  </Txt>
                </Pressable>
              ))}
            </ScrollView>
          </View>
        </Modal>
      )}
    </>
  );
}

export const styles = StyleSheet.create({
  fill: { flex: 1 },
  shrink: { flexShrink: 1 },
  /** Takes the room that is left. Without a minimum, a browser would keep an input wide. */
  grow: { flex: 1, minWidth: 0 },
  content: { padding: 16, gap: 12 },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  card: { borderWidth: 1, borderRadius: 12, padding: 14, gap: 8 },
  button: {
    minHeight: 44,
    maxWidth: '100%',
    paddingVertical: 8,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  textButton: { minHeight: 32, justifyContent: 'center' },
  pill: {
    minHeight: 40,
    borderWidth: 1,
    borderRadius: 20,
    paddingHorizontal: 14,
    justifyContent: 'center',
  },
  pillText: { fontSize: 14 },
  badge: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 8, paddingVertical: 1, maxWidth: '100%' },
  // 16 points, because iOS browsers zoom in on anything smaller.
  field: { borderWidth: 1, borderRadius: 10, padding: 12, fontSize: 16, minHeight: 46 },
  multiline: { minHeight: 80, maxHeight: 220, textAlignVertical: 'top' },
  notice: { borderWidth: 1, borderRadius: 12, padding: 14, gap: 8 },
  loading: { padding: 32, alignItems: 'center' },
  sheetHeader: { borderBottomWidth: 1, padding: 14, gap: 8 },
  sheetFooter: { borderTopWidth: 1, padding: 14, gap: 10 },
  backdrop: { backgroundColor: 'rgba(10, 13, 18, 0.45)' },
  options: {
    marginTop: 'auto',
    maxHeight: '75%',
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    padding: 16,
    gap: 8,
  },
  option: { minHeight: 48, justifyContent: 'center', borderTopWidth: StyleSheet.hairlineWidth },
});
