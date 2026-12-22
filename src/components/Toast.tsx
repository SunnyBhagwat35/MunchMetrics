import { useCallback, useEffect, useRef, useState } from 'react';
import { Animated, Platform, StyleSheet, Text, View } from 'react-native';

import { colors } from '../theme';

export interface ToastMessage {
  /** Changes on every call, so the same text shown twice still animates in again. */
  id: number;
  text: string;
  error: boolean;
}

/**
 * Short message that floats over the screen and goes away by itself.
 * `show` is stable, so it is safe in effect and callback dependency lists.
 */
export function useToast(): { toast: ToastMessage | null; show: (text: string, error?: boolean) => void } {
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const nextId = useRef(1);

  const show = useCallback((text: string, error = false) => {
    if (timer.current) clearTimeout(timer.current);
    setToast({ id: nextId.current++, text, error });
    // Errors stay longer: they usually ask the user to do something.
    timer.current = setTimeout(() => setToast(null), error ? 4000 : 2000);
  }, []);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    []
  );

  return { toast, show };
}

/**
 * Renders the message along the bottom edge of its parent, on top of the content.
 * It takes no space in the layout and lets taps through, so nothing on the
 * screen moves or is blocked while it is showing. Put it inside the View it
 * should float over; `bottom` is its distance from that View's bottom edge.
 */
export function Toast({ message, bottom = 12 }: { message: ToastMessage | null; bottom?: number }) {
  if (!message) return null;
  return <Bubble key={message.id} message={message} bottom={bottom} />;
}

function Bubble({ message, bottom }: { message: ToastMessage; bottom: number }) {
  const [opacity] = useState(() => new Animated.Value(0));

  useEffect(() => {
    // The native driver does not exist in a browser build.
    Animated.timing(opacity, { toValue: 1, duration: 150, useNativeDriver: Platform.OS !== 'web' }).start();
  }, [opacity]);

  return (
    <Animated.View style={[styles.layer, { bottom, opacity }]}>
      <View
        accessibilityLiveRegion="polite"
        accessibilityRole={message.error ? 'alert' : undefined}
        style={[styles.toast, message.error && styles.error]}
      >
        <Text style={[styles.text, message.error && styles.errorText]}>{message.text}</Text>
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  // Full-width strip along the bottom of the parent; the pill is centred inside it.
  layer: {
    position: 'absolute',
    left: 12,
    right: 12,
    alignItems: 'center',
    // Taps go straight through to the buttons underneath.
    pointerEvents: 'none',
  },
  toast: {
    maxWidth: '100%',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 22,
    backgroundColor: colors.accent,
    // Lift it off the content behind it.
    elevation: 6,
    shadowColor: '#000',
    shadowOpacity: 0.4,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
  },
  error: { backgroundColor: '#8A2B2B' },
  text: { color: colors.onAccent, fontWeight: '800', fontSize: 14, textAlign: 'center' },
  errorText: { color: colors.text },
});
