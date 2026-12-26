import Ionicons from '@expo/vector-icons/Ionicons';
import { useFocusEffect, useRouter } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Toast, useToast } from '../../components/Toast';
import { dayOrders, startEdit, voidOrder } from '../../db/orders';
import { dayTotals } from '../../db/sales';
import type { Order } from '../../db/types';
import { addDays, dayKey, formatDay, formatTime } from '../../lib/date';
import { inr } from '../../lib/format';
import { colors, radius } from '../../theme';

interface DayData {
  day: string;
  orders: Order[];
  /** Everything sold that day, including sales from before orders existed. */
  totals: { qty: number; revenue: number };
}

export default function OrdersScreen() {
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();
  const router = useRouter();

  const [day, setDay] = useState(dayKey());
  const [data, setData] = useState<DayData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { toast, show: flash } = useToast();

  const today = dayKey();
  const isToday = day === today;

  const load = useCallback(
    async (forDay: string) => {
      const [orders, totals] = await Promise.all([dayOrders(db, forDay), dayTotals(db, forDay)]);
      return { day: forDay, orders, totals };
    },
    [db]
  );

  // Reload whenever the tab is opened or the day changes.
  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      setError(null);
      load(day)
        .then((result) => {
          if (!cancelled) setData(result);
        })
        .catch(() => {
          if (!cancelled) setError('Could not load orders. Close the app fully, open it again and retry.');
        });
      return () => {
        cancelled = true;
      };
    }, [load, day])
  );

  /** Open the order on the Tally screen, where items can be added or taken out and then saved. */
  const edit = (order: Order) => {
    startEdit(db, order.id)
      .then((editing) => {
        if (editing) router.navigate('/');
        else flash('That order is no longer there.', true);
      })
      .catch(() => flash('Could not open the order. Try again.', true));
  };

  const remove = (order: Order) =>
    Alert.alert(
      `Remove order #${order.number}?`,
      `${order.qty} ${order.qty === 1 ? 'item' : 'items'} · ${inr(order.total)}\n\nIts items leave the sales totals. This cannot be undone.`,
      [
        { text: 'Keep', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: () => {
            voidOrder(db, order.id)
              .then((removed) => {
                if (removed) flash(`Order #${removed.number} removed`);
                return load(order.day);
              })
              .then(setData)
              .catch(() => setError('Could not remove the order. Try again.'));
          },
        },
      ]
    );

  const fresh = data && data.day === day ? data : null;
  const orderRevenue = fresh ? fresh.orders.reduce((sum, o) => sum + o.total, 0) : 0;
  const count = fresh ? fresh.orders.length : 0;
  // Sales recorded before the app tracked orders have no order to show.
  const loose = fresh
    ? { qty: fresh.totals.qty - fresh.orders.reduce((n, o) => n + o.qty, 0), revenue: fresh.totals.revenue - orderRevenue }
    : null;

  return (
    <View style={[styles.screen, { paddingTop: insets.top }]}>
      <View style={styles.periodRow}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Previous day"
          onPress={() => setDay(addDays(day, -1))}
          style={({ pressed }) => [styles.arrow, pressed && styles.pressed]}
        >
          <Ionicons name="chevron-back" size={22} color={colors.text} />
        </Pressable>
        <Text style={styles.periodLabel}>{isToday ? `Today · ${formatDay(day)}` : formatDay(day)}</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Next day"
          accessibilityState={{ disabled: isToday }}
          disabled={isToday}
          onPress={() => setDay(addDays(day, 1))}
          style={({ pressed }) => [styles.arrow, isToday && styles.arrowDisabled, pressed && styles.pressed]}
        >
          <Ionicons name="chevron-forward" size={22} color={colors.text} />
        </Pressable>
      </View>

      {fresh && count > 0 ? (
        <View style={styles.summary}>
          <Text style={styles.summaryMain}>
            {count} {count === 1 ? 'order' : 'orders'} · {inr(orderRevenue)}
          </Text>
          <Text style={styles.summarySub}>Average {inr(orderRevenue / count)} per order</Text>
        </View>
      ) : null}

      {error ? <Text style={styles.error}>{error}</Text> : null}
      {!error && !fresh ? <ActivityIndicator color={colors.accent} style={styles.loading} /> : null}

      {fresh ? (
        <FlatList
          data={fresh.orders}
          keyExtractor={(o) => o.id}
          contentContainerStyle={styles.list}
          ListEmptyComponent={
            <Text style={styles.empty}>
              {isToday ? 'No orders yet today. Add items on the Tally tab and press Place order.' : 'No orders on this day.'}
            </Text>
          }
          ListFooterComponent={
            loose && loose.qty > 0 ? (
              <Text style={styles.footnote}>
                Plus {loose.qty} {loose.qty === 1 ? 'item' : 'items'} ({inr(loose.revenue)}) sold before orders were tracked.
              </Text>
            ) : undefined
          }
          renderItem={({ item }) => <OrderCard order={item} onEdit={edit} onRemove={remove} />}
        />
      ) : null}

      <Toast message={toast} />
    </View>
  );
}

function OrderCard({
  order,
  onEdit,
  onRemove,
}: {
  order: Order;
  onEdit: (order: Order) => void;
  onRemove: (order: Order) => void;
}) {
  return (
    <View style={styles.card}>
      <View style={styles.cardTop}>
        <Text style={styles.number}>#{order.number}</Text>
        <Text style={styles.time}>{formatTime(order.placedAt)}</Text>
        <Text style={styles.total}>{inr(order.total)}</Text>
      </View>
      {order.lines.map((line, i) => (
        <View key={i} style={styles.line}>
          <Text style={styles.lineQty}>{line.qty} ×</Text>
          <Text style={styles.lineName}>
            {line.itemName}
            {line.variantLabel ? ` (${line.variantLabel})` : ''}
          </Text>
          <Text style={styles.lineAmount}>{inr(line.amount)}</Text>
        </View>
      ))}
      <View style={styles.actions}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Edit order number ${order.number}`}
          accessibilityHint="Opens the order on the Tally screen to add or remove items."
          onPress={() => onEdit(order)}
          style={({ pressed }) => [styles.action, pressed && styles.pressed]}
        >
          <Text style={styles.editText}>Edit order</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Remove order number ${order.number}`}
          onPress={() => onRemove(order)}
          style={({ pressed }) => [styles.action, pressed && styles.pressed]}
        >
          <Text style={styles.removeText}>Remove order</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  pressed: { opacity: 0.6 },

  periodRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 6, paddingTop: 6 },
  arrow: { width: 48, height: 44, alignItems: 'center', justifyContent: 'center' },
  arrowDisabled: { opacity: 0.25 },
  periodLabel: { flex: 1, textAlign: 'center', color: colors.text, fontSize: 16, fontWeight: '800' },

  summary: { alignItems: 'center', paddingBottom: 8 },
  summaryMain: { color: colors.accent, fontSize: 22, fontWeight: '900' },
  summarySub: { color: colors.textDim, fontSize: 12, fontWeight: '600' },

  loading: { marginTop: 40 },
  empty: { color: colors.textDim, textAlign: 'center', marginTop: 40, fontSize: 15, lineHeight: 21, paddingHorizontal: 24 },
  error: { color: colors.danger, textAlign: 'center', marginVertical: 12, fontSize: 14, lineHeight: 20, paddingHorizontal: 16 },
  footnote: { color: colors.textDim, textAlign: 'center', fontSize: 12, marginTop: 6 },

  list: { padding: 10, paddingBottom: 28, gap: 10 },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 12,
    gap: 6,
  },
  cardTop: { flexDirection: 'row', alignItems: 'baseline', gap: 10 },
  number: { color: colors.accent, fontSize: 18, fontWeight: '900' },
  time: { flex: 1, color: colors.textDim, fontSize: 13, fontWeight: '600' },
  total: { color: colors.text, fontSize: 18, fontWeight: '900' },
  line: { flexDirection: 'row', alignItems: 'baseline', gap: 8 },
  lineQty: { width: 30, color: colors.text, fontSize: 14, fontWeight: '800' },
  lineName: { flex: 1, color: colors.text, fontSize: 14 },
  lineAmount: { color: colors.textDim, fontSize: 13 },
  // Tall enough to press comfortably, far enough apart not to hit the wrong one.
  actions: { flexDirection: 'row', justifyContent: 'space-between' },
  action: { minHeight: 44, justifyContent: 'center', paddingRight: 12 },
  editText: { color: colors.accent, fontSize: 13, fontWeight: '800' },
  removeText: { color: colors.danger, fontSize: 13, fontWeight: '700' },
});
