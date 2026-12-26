import Ionicons from '@expo/vector-icons/Ionicons';
import { useFocusEffect } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, AppState, Pressable, ScrollView, StyleSheet, Text, View, type ScrollViewInstance } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Toast, useToast } from '../../components/Toast';
import { groupMenu, loadMenu } from '../../db/menu';
import {
  addToCart,
  cancelEdit,
  cartSummary,
  clearCart,
  dayOrderCount,
  getEditing,
  nextOrderNumber,
  placeOrder,
  removeFromCart,
  saveEdit,
  type EditingOrder,
} from '../../db/orders';
import { dayTotals } from '../../db/sales';
import type { MenuItem, MenuSection, Variant } from '../../db/types';
import { dayKey, formatDay } from '../../lib/date';
import { inr } from '../../lib/format';
import { colors, dietColor, radius } from '../../theme';

type Counts = Record<string, number>;

export default function TallyScreen() {
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();

  const [sections, setSections] = useState<MenuSection[]>([]);
  // The order being built: quantity per button, and its running total.
  const [counts, setCounts] = useState<Counts>({});
  const [cart, setCart] = useState({ qty: 0, total: 0 });
  // Today so far (placed orders only).
  const [totals, setTotals] = useState({ qty: 0, revenue: 0, orders: 0 });
  const [orderNo, setOrderNo] = useState(1);
  // Set while a placed order is open for editing (started from the Orders tab). The
  // buttons and the bar then show that order instead of the new one being built.
  const [editing, setEditing] = useState<EditingOrder | null>(null);
  const [placing, setPlacing] = useState(false);
  const [day, setDay] = useState(dayKey());
  const [loaded, setLoaded] = useState(false);
  const { toast, show: flash } = useToast();

  const scrollRef = useRef<ScrollViewInstance>(null);
  const sectionY = useRef<Record<string, number>>({});
  // Database writes run one after another in tap order, so a fast "tap, tap, hold"
  // can never be applied out of sequence.
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  // Counts taps, so a database read that started before a tap can tell it is out of date.
  const tapSeq = useRef(0);

  const enqueue = useCallback(<T,>(op: () => Promise<T>): Promise<T> => {
    const next = queue.current.then(op, op);
    queue.current = next.catch(() => undefined);
    return next;
  }, []);

  /** Read the menu, the open order (or the order being edited) and today's totals from SQLite (the source of truth). */
  const read = useCallback(async () => {
    const today = dayKey();
    const edit = await getEditing(db);
    const [items, open, t, orders, next] = await Promise.all([
      loadMenu(db),
      cartSummary(db, edit?.id ?? null),
      dayTotals(db, today),
      dayOrderCount(db, today),
      nextOrderNumber(db, today),
    ]);
    return { today, items, open, totals: { ...t, orders }, next, edit };
  }, [db]);

  const safeReload = useCallback(() => {
    const run = (): Promise<void> => {
      const seen = tapSeq.current;
      return enqueue(read).then((data) => {
        // A tap made while this read was waiting or running is written after it, so this
        // result is missing that item. Showing it would hide the tap; read again instead.
        if (tapSeq.current !== seen) return run();
        setSections(groupMenu(data.items));
        setCounts(data.open.counts);
        setCart({ qty: data.open.qty, total: data.open.total });
        setTotals(data.totals);
        setOrderNo(data.next);
        setEditing(data.edit);
        setDay(data.today);
        setLoaded(true);
      });
    };
    run().catch(() => flash('Could not load sales. Close and reopen the app.', true));
  }, [enqueue, read, flash]);

  // Refresh when the tab is opened (menu may have been edited) ...
  useFocusEffect(safeReload);
  // ... and when the app comes back to the foreground (it may be a new day).
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') safeReload();
    });
    return () => sub.remove();
  }, [safeReload]);

  /**
   * Which order a tap belongs to, decided when the write runs (not when the button was
   * pressed): a tap made straight after "Save order" then lands in the new order, because
   * the save ahead of it in the queue has already closed the edit.
   */
  const target = useCallback(async () => (await getEditing(db))?.id ?? null, [db]);

  /** A tap adds one item to the open order. Nothing is sold until "Place order" (or "Save order" when editing). */
  const onTap = useCallback(
    (item: MenuItem, variant: Variant) => {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined);
      // Update the screen immediately; the write follows in the queue.
      tapSeq.current += 1;
      setCounts((c) => ({ ...c, [variant.id]: (c[variant.id] ?? 0) + 1 }));
      setCart((c) => ({ qty: c.qty + 1, total: c.total + variant.price }));
      enqueue(async () => addToCart(db, item, variant, new Date(), await target())).catch(() => {
        flash(`Could not add ${item.name}. Tap again.`, true);
        safeReload(); // drop the optimistic count
      });
    },
    [db, enqueue, flash, safeReload, target]
  );

  /** Take one item back out of the open order: the last tap, or the last tap on one button. */
  const remove = useCallback(
    (variantId?: string) => {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => undefined);
      enqueue(async () => removeFromCart(db, variantId, await target()))
        .then((removed) => {
          if (removed) {
            flash(`Removed 1 × ${removed.itemName}${removed.variantLabel ? ` (${removed.variantLabel})` : ''}`);
          }
          safeReload();
        })
        .catch(() => flash('Could not remove the item. Try again.', true));
    },
    [db, enqueue, flash, safeReload, target]
  );

  /** Turn the open order into sales and start a new, empty order. */
  const onPlace = useCallback(() => {
    setPlacing(true);
    // Queued behind any taps still being written, so the order always contains them.
    enqueue(() => placeOrder(db))
      .then((order) => {
        if (order) {
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => undefined);
          flash(`Order #${order.number} placed · ${order.qty} ${order.qty === 1 ? 'item' : 'items'} · ${inr(order.total)}`);
        }
      })
      .catch(() => flash('Could not place the order. Nothing was lost; press Place order again.', true))
      .finally(() => {
        setPlacing(false);
        safeReload();
      });
  }, [db, enqueue, flash, safeReload]);

  /** Apply the edit to the placed order and go back to the new order. */
  const onSaveEdit = useCallback(() => {
    setPlacing(true);
    enqueue(() => saveEdit(db))
      .then((saved) => {
        if (saved) {
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => undefined);
          flash(`Order #${saved.number} updated · ${saved.qty} ${saved.qty === 1 ? 'item' : 'items'} · ${inr(saved.total)}`);
        }
      })
      .catch(() => flash('Could not save the order. Nothing was changed; press Save order again.', true))
      .finally(() => {
        setPlacing(false);
        safeReload();
      });
  }, [db, enqueue, flash, safeReload]);

  /** Drop the edit. The placed order was never changed, so there is nothing to undo. */
  const onCancelEdit = useCallback(() => {
    enqueue(() => cancelEdit(db))
      .then((order) => {
        if (order) flash(`Order #${order.number} left as it was`);
      })
      .catch(() => flash('Could not close the edit. Try again.', true))
      .finally(safeReload);
  }, [db, enqueue, flash, safeReload]);

  const onClear = useCallback(() => {
    Alert.alert('Clear this order?', 'Removes every item from the order you are building. Orders already placed are not changed.', [
      { text: 'Keep', style: 'cancel' },
      {
        text: 'Clear',
        style: 'destructive',
        onPress: () => {
          enqueue(() => clearCart(db))
            .then(() => flash('Order cleared'))
            .catch(() => flash('Could not clear the order. Try again.', true))
            .finally(safeReload);
        },
      },
    ]);
  }, [db, enqueue, flash, safeReload]);

  const jumpTo = (section: string) => {
    scrollRef.current?.scrollTo({ y: Math.max(0, (sectionY.current[section] ?? 0) - 4), animated: true });
  };

  return (
    <View style={[styles.screen, { paddingTop: insets.top }]}>
      {/* Messages float over the section chips: nothing moves, and no menu button is covered. */}
      <View>
        <View style={styles.header}>
          <View style={styles.headerText}>
            <Text style={styles.headerDay}>Today · {formatDay(day)}</Text>
            <View style={styles.totalRow}>
              <Text style={styles.total}>{inr(totals.revenue)}</Text>
              <Text style={styles.totalQty}>
                {totals.orders} {totals.orders === 1 ? 'order' : 'orders'} · {totals.qty} {totals.qty === 1 ? 'item' : 'items'}
              </Text>
            </View>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Undo last tap in this order"
            accessibilityState={{ disabled: cart.qty === 0 }}
            onPress={() => remove()}
            disabled={cart.qty === 0}
            style={({ pressed }) => [styles.undo, cart.qty === 0 && styles.undoDisabled, pressed && styles.pressed]}
          >
            <Ionicons name="arrow-undo" size={18} color={colors.text} />
            <Text style={styles.undoText}>Undo</Text>
          </Pressable>
        </View>

        {sections.length > 1 ? (
          <View style={styles.chips}>
            {sections.map((s) => (
              <Pressable
                key={s.name}
                accessibilityRole="button"
                accessibilityLabel={`Jump to ${s.name}`}
                onPress={() => jumpTo(s.name)}
                style={({ pressed }) => [styles.chip, pressed && styles.pressed]}
              >
                <Text style={styles.chipText} numberOfLines={1}>
                  {s.name}
                </Text>
              </Pressable>
            ))}
          </View>
        ) : null}
        <Toast message={toast} bottom={6} />
      </View>

      <ScrollView ref={scrollRef} contentContainerStyle={styles.content}>
        {loaded && sections.length === 0 ? (
          <Text style={styles.empty}>No items on the menu. Add some in More → Edit menu.</Text>
        ) : null}

        {sections.map((section) => (
          <View
            key={section.name}
            onLayout={(e) => {
              sectionY.current[section.name] = e.nativeEvent.layout.y;
            }}
          >
            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>{section.name}</Text>
            </View>

            {section.featured.map((item) => (
              <FeaturedTile key={item.id} item={item} counts={counts} onTap={onTap} onRemove={remove} />
            ))}

            {/* Groups sit side by side, two per row, like the printed menu. */}
            {pairs(section.groups).map((row, i) => (
              <View key={i} style={styles.columns}>
                {row.map((group) => (
                  <View key={group.name} style={styles.column}>
                    <View style={styles.groupLabel}>
                      {dietColor(group.name) ? (
                        <View style={[styles.dot, { backgroundColor: dietColor(group.name) ?? undefined }]} />
                      ) : null}
                      <Text style={styles.groupText} numberOfLines={1}>
                        {group.name}
                      </Text>
                    </View>
                    {group.items.map((item) => (
                      <ItemTile key={item.id} item={item} counts={counts} onTap={onTap} onRemove={remove} />
                    ))}
                  </View>
                ))}
              </View>
            ))}
          </View>
        ))}

        {sections.length > 0 ? (
          <Text style={styles.hint}>Tap = add 1 to the order · Press and hold = remove 1</Text>
        ) : null}
      </ScrollView>

      {editing ? (
        // A placed order is open for editing: same bar, but it saves into that order.
        <View style={[styles.orderBar, styles.orderBarEditing]}>
          <View style={styles.orderText}>
            <Text style={styles.orderTitle} numberOfLines={1}>
              Editing order #{editing.number}
              {editing.day !== day ? ` · ${formatDay(editing.day)}` : ''}
            </Text>
            <Text style={styles.orderDetail} numberOfLines={1}>
              {cart.qty === 0 ? 'No items left' : `${cart.qty} ${cart.qty === 1 ? 'item' : 'items'} · ${inr(cart.total)}`}
            </Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Cancel editing order number ${editing.number}`}
            onPress={onCancelEdit}
            disabled={placing}
            style={({ pressed }) => [styles.clear, pressed && styles.pressed]}
          >
            <Text style={styles.clearText}>Cancel</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Save order number ${editing.number}`}
            accessibilityState={{ disabled: cart.qty === 0 || placing, busy: placing }}
            onPress={onSaveEdit}
            disabled={cart.qty === 0 || placing}
            style={({ pressed }) => [styles.place, (cart.qty === 0 || placing) && styles.placeDisabled, pressed && styles.pressed]}
          >
            <Text style={styles.placeText}>Save order</Text>
          </Pressable>
        </View>
      ) : (
        // The order being built. Always visible so the layout does not jump when the first item is added.
        <View style={styles.orderBar}>
          <View style={styles.orderText}>
            <Text style={styles.orderTitle}>Order #{orderNo}</Text>
            <Text style={styles.orderDetail} numberOfLines={1}>
              {cart.qty === 0 ? 'Tap items to add' : `${cart.qty} ${cart.qty === 1 ? 'item' : 'items'} · ${inr(cart.total)}`}
            </Text>
          </View>
          {cart.qty > 0 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Clear this order"
              onPress={onClear}
              disabled={placing}
              style={({ pressed }) => [styles.clear, pressed && styles.pressed]}
            >
              <Text style={styles.clearText}>Clear</Text>
            </Pressable>
          ) : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Place order number ${orderNo}`}
            accessibilityState={{ disabled: cart.qty === 0 || placing, busy: placing }}
            onPress={onPlace}
            disabled={cart.qty === 0 || placing}
            style={({ pressed }) => [styles.place, (cart.qty === 0 || placing) && styles.placeDisabled, pressed && styles.pressed]}
          >
            <Text style={styles.placeText}>Place order</Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}

function pairs<T>(list: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += 2) out.push(list.slice(i, i + 2));
  return out;
}

interface TileProps {
  item: MenuItem;
  counts: Counts;
  onTap: (item: MenuItem, variant: Variant) => void;
  onRemove: (variantId: string) => void;
}

function a11yLabel(item: MenuItem, v: Variant, n: number): string {
  return `${item.name}${v.label ? ` ${v.label}` : ''}, ${v.price} rupees, ${n} in this order`;
}

/** Single-price items: the whole tile is the button. Half/Full items: one button per size. */
function ItemTile({ item, counts, onTap, onRemove }: TileProps) {
  if (item.variants.length === 1) {
    const v = item.variants[0];
    const n = counts[v.id] ?? 0;
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={a11yLabel(item, v, n)}
        accessibilityHint="Tap to add one to the order. Press and hold to remove one."
        onPress={() => onTap(item, v)}
        onLongPress={() => onRemove(v.id)}
        delayLongPress={350}
        style={({ pressed }) => [styles.tile, styles.single, n > 0 && styles.tileSold, pressed && styles.tilePressed]}
      >
        <Text style={styles.itemName} numberOfLines={2}>
          {item.name}
        </Text>
        <View style={styles.singleRight}>
          <Text style={styles.price}>{inr(v.price)}</Text>
          <Count n={n} />
        </View>
      </Pressable>
    );
  }

  return (
    <View style={styles.tile}>
      <Text style={styles.itemName} numberOfLines={2}>
        {item.name}
      </Text>
      <View style={styles.variantRow}>
        {item.variants.map((v) => {
          const n = counts[v.id] ?? 0;
          return (
            <Pressable
              key={v.id}
              accessibilityRole="button"
              accessibilityLabel={a11yLabel(item, v, n)}
              accessibilityHint="Tap to add one to the order. Press and hold to remove one."
              onPress={() => onTap(item, v)}
              onLongPress={() => onRemove(v.id)}
              delayLongPress={350}
              style={({ pressed }) => [styles.variant, n > 0 && styles.variantSold, pressed && styles.tilePressed]}
            >
              <View>
                <Text style={[styles.variantLabel, n > 0 && styles.onAccentDim]}>{v.label}</Text>
                <Text style={[styles.variantPrice, n > 0 && styles.onAccent]}>{inr(v.price)}</Text>
              </View>
              {n > 0 ? <Text style={styles.variantCount}>{n}</Text> : null}
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

function FeaturedTile({ item, counts, onTap, onRemove }: TileProps) {
  const v = item.variants[0];
  const n = counts[v.id] ?? 0;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={a11yLabel(item, v, n)}
      accessibilityHint="Tap to add one to the order. Press and hold to remove one."
      onPress={() => onTap(item, v)}
      onLongPress={() => onRemove(v.id)}
      delayLongPress={350}
      style={({ pressed }) => [styles.featured, n > 0 && styles.tileSold, pressed && styles.tilePressed]}
    >
      <View style={styles.featuredText}>
        <Text style={styles.featuredCaption}>★ CUSTOMER FAVOURITE ★</Text>
        <Text style={styles.featuredName} numberOfLines={1}>
          {item.name}
        </Text>
      </View>
      <View style={styles.pricePill}>
        <Text style={styles.pricePillText}>{inr(v.price)}</Text>
      </View>
      <Count n={n} large />
    </Pressable>
  );
}

function Count({ n, large = false }: { n: number; large?: boolean }) {
  if (n === 0) return null;
  return (
    <View style={[styles.count, large && styles.countLarge]}>
      <Text style={[styles.countText, large && styles.countTextLarge]}>{n}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  pressed: { opacity: 0.6 },

  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, paddingTop: 8, paddingBottom: 8, gap: 12 },
  headerText: { flex: 1 },
  headerDay: { color: colors.textDim, fontSize: 12, fontWeight: '700', letterSpacing: 0.5 },
  totalRow: { flexDirection: 'row', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' },
  total: { color: colors.accent, fontSize: 30, fontWeight: '900' },
  totalQty: { color: colors.text, fontSize: 14, fontWeight: '600' },
  undo: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 44,
    paddingHorizontal: 14,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceAlt,
  },
  undoDisabled: { opacity: 0.35 },
  undoText: { color: colors.text, fontWeight: '700', fontSize: 14 },

  chips: { flexDirection: 'row', gap: 8, paddingHorizontal: 10, paddingBottom: 8 },
  chip: {
    flex: 1,
    minHeight: 36,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 18,
    borderWidth: 1,
    borderColor: colors.accentDim,
    paddingHorizontal: 8,
  },
  chipText: { color: colors.accent, fontSize: 12, fontWeight: '800' },

  content: { paddingHorizontal: 10, paddingBottom: 28 },
  empty: { color: colors.textDim, textAlign: 'center', marginTop: 40, fontSize: 15 },

  // Yellow strip with dark lettering, like the brush-stroke headings on the card.
  sectionHeader: {
    alignSelf: 'center',
    backgroundColor: colors.accent,
    borderRadius: 6,
    paddingHorizontal: 22,
    paddingVertical: 4,
    marginTop: 12,
    marginBottom: 8,
    transform: [{ rotate: '-1deg' }],
  },
  sectionTitle: { color: colors.onAccent, fontSize: 20, fontWeight: '900', letterSpacing: 1.5, textTransform: 'uppercase' },

  columns: { flexDirection: 'row', gap: 8, alignItems: 'flex-start' },
  column: { flex: 1, gap: 6 },
  groupLabel: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 2, marginTop: 2 },
  dot: { width: 9, height: 9, borderRadius: 5 },
  groupText: { color: colors.accent, fontSize: 12, fontWeight: '800', letterSpacing: 0.8, textTransform: 'uppercase' },

  tile: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 8,
    gap: 6,
  },
  // Tall enough for price + count badge, so a tile doesn't grow (and shift its column) on the first tap.
  single: { minHeight: 66, flexDirection: 'row', alignItems: 'center', gap: 6 },
  tileSold: { borderColor: colors.accent },
  tilePressed: { backgroundColor: colors.accentDim },
  itemName: { color: colors.text, fontSize: 13.5, fontWeight: '700', flexShrink: 1, flexGrow: 1, lineHeight: 17 },
  singleRight: { alignItems: 'flex-end', gap: 3 },
  price: { color: colors.accent, fontSize: 15, fontWeight: '800' },

  variantRow: { flexDirection: 'row', gap: 6 },
  variant: {
    flex: 1,
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 8,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceAlt,
  },
  variantSold: { backgroundColor: colors.accent, borderColor: colors.accent },
  variantLabel: { color: colors.textDim, fontSize: 10.5, fontWeight: '700', textTransform: 'uppercase' },
  variantPrice: { color: colors.accent, fontSize: 15, fontWeight: '800' },
  variantCount: { color: colors.onAccent, fontSize: 20, fontWeight: '900' },
  onAccent: { color: colors.onAccent },
  onAccentDim: { color: '#5C4708' },

  featured: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minHeight: 64,
    paddingHorizontal: 12,
    paddingVertical: 8,
    marginBottom: 8,
    borderRadius: radius.md,
    borderWidth: 1.5,
    borderColor: colors.accentDim,
    backgroundColor: colors.surface,
  },
  featuredText: { flex: 1 },
  featuredCaption: { color: colors.accent, fontSize: 10.5, fontWeight: '800', letterSpacing: 1 },
  featuredName: { color: colors.text, fontSize: 19, fontWeight: '800', fontStyle: 'italic' },
  pricePill: { backgroundColor: colors.accent, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 4 },
  pricePillText: { color: colors.onAccent, fontSize: 20, fontWeight: '900' },

  count: {
    minWidth: 24,
    height: 24,
    borderRadius: 12,
    paddingHorizontal: 6,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.accent,
  },
  countLarge: { minWidth: 32, height: 32, borderRadius: 16 },
  countText: { color: colors.onAccent, fontSize: 13, fontWeight: '900' },
  countTextLarge: { fontSize: 17 },

  hint: { color: colors.textDim, textAlign: 'center', fontSize: 12, marginTop: 18 },

  orderBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    backgroundColor: colors.surface,
  },
  // Yellow edge so it is obvious the bar is changing an existing order, not building a new one.
  orderBarEditing: { borderTopWidth: 3, borderTopColor: colors.accent, backgroundColor: colors.surfaceAlt },
  orderText: { flex: 1 },
  orderTitle: { color: colors.accent, fontSize: 12, fontWeight: '800', letterSpacing: 0.5 },
  orderDetail: { color: colors.text, fontSize: 16, fontWeight: '800' },
  clear: { minHeight: 48, justifyContent: 'center', paddingHorizontal: 12 },
  clearText: { color: colors.textDim, fontSize: 14, fontWeight: '700' },
  place: {
    minHeight: 52,
    justifyContent: 'center',
    paddingHorizontal: 20,
    borderRadius: radius.md,
    backgroundColor: colors.accent,
  },
  placeDisabled: { opacity: 0.35 },
  placeText: { color: colors.onAccent, fontSize: 16, fontWeight: '900' },
});
