import Ionicons from '@expo/vector-icons/Ionicons';
import { useFocusEffect } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Pressable, ScrollView, StyleSheet, Text, View, type ScrollViewInstance } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { groupMenu, loadMenu } from '../../db/menu';
import { dayCounts, dayTotals, recordSale, voidLastSale } from '../../db/sales';
import type { MenuItem, MenuSection, Variant } from '../../db/types';
import { dayKey, formatDay } from '../../lib/date';
import { inr } from '../../lib/format';
import { colors, dietColor, radius } from '../../theme';

type Counts = Record<string, number>;

export default function TallyScreen() {
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();

  const [sections, setSections] = useState<MenuSection[]>([]);
  const [counts, setCounts] = useState<Counts>({});
  const [totals, setTotals] = useState({ qty: 0, revenue: 0 });
  const [day, setDay] = useState(dayKey());
  const [loaded, setLoaded] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);

  const scrollRef = useRef<ScrollViewInstance>(null);
  const sectionY = useRef<Record<string, number>>({});
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Database writes run one after another in tap order, so a fast "tap, tap, hold"
  // can never be applied out of sequence.
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  const enqueue = useCallback(<T,>(op: () => Promise<T>): Promise<T> => {
    const next = queue.current.then(op, op);
    queue.current = next.catch(() => undefined);
    return next;
  }, []);

  const flash = useCallback((text: string, error = false) => {
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    setNotice({ text, error });
    noticeTimer.current = setTimeout(() => setNotice(null), error ? 4000 : 2000);
  }, []);

  useEffect(
    () => () => {
      if (noticeTimer.current) clearTimeout(noticeTimer.current);
    },
    []
  );

  /** Re-read menu and today's counts from SQLite (the source of truth). */
  const reload = useCallback(async () => {
    const today = dayKey();
    const [items, c, t] = await Promise.all([loadMenu(db), dayCounts(db, today), dayTotals(db, today)]);
    setSections(groupMenu(items));
    setCounts(c);
    setTotals(t);
    setDay(today);
    setLoaded(true);
  }, [db]);

  const safeReload = useCallback(() => {
    enqueue(reload).catch(() => flash('Could not load sales. Close and reopen the app.', true));
  }, [enqueue, reload, flash]);

  // Refresh when the tab is opened (menu may have been edited) ...
  useFocusEffect(safeReload);
  // ... and when the app comes back to the foreground (it may be a new day).
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') safeReload();
    });
    return () => sub.remove();
  }, [safeReload]);

  const onTap = useCallback(
    (item: MenuItem, variant: Variant) => {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined);
      const sameDay = dayKey() === day;
      if (sameDay) {
        // Update the screen immediately; the write follows in the queue.
        setCounts((c) => ({ ...c, [variant.id]: (c[variant.id] ?? 0) + 1 }));
        setTotals((t) => ({ qty: t.qty + 1, revenue: t.revenue + variant.price }));
      }
      enqueue(() => recordSale(db, item, variant))
        .then(() => {
          if (!sameDay) safeReload(); // midnight passed while the app was open
        })
        .catch(() => {
          flash(`Could not save ${item.name}. Tap again.`, true);
          safeReload(); // drop the optimistic count
        });
    },
    [db, day, enqueue, flash, safeReload]
  );

  const remove = useCallback(
    (variantId?: string) => {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => undefined);
      enqueue(() => voidLastSale(db, dayKey(), variantId))
        .then((removed) => {
          if (removed) {
            flash(`Removed 1 × ${removed.itemName}${removed.variantLabel ? ` (${removed.variantLabel})` : ''}`);
          }
          safeReload();
        })
        .catch(() => flash('Could not remove the sale. Try again.', true));
    },
    [db, enqueue, flash, safeReload]
  );

  const jumpTo = (section: string) => {
    scrollRef.current?.scrollTo({ y: Math.max(0, (sectionY.current[section] ?? 0) - 4), animated: true });
  };

  return (
    <View style={[styles.screen, { paddingTop: insets.top }]}>
      <View style={styles.header}>
        <View style={styles.headerText}>
          <Text style={styles.headerDay}>Today · {formatDay(day)}</Text>
          <View style={styles.totalRow}>
            <Text style={styles.total}>{inr(totals.revenue)}</Text>
            <Text style={styles.totalQty}>
              {totals.qty} {totals.qty === 1 ? 'item' : 'items'} sold
            </Text>
          </View>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Undo last tap"
          onPress={() => remove()}
          disabled={totals.qty === 0}
          style={({ pressed }) => [styles.undo, totals.qty === 0 && styles.undoDisabled, pressed && styles.pressed]}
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

      {notice ? (
        <View style={[styles.notice, notice.error && styles.noticeError]} accessibilityLiveRegion="polite">
          <Text style={[styles.noticeText, notice.error && { color: colors.text }]}>{notice.text}</Text>
        </View>
      ) : null}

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

        {sections.length > 0 ? <Text style={styles.hint}>Tap = 1 sold · Press and hold = remove 1</Text> : null}
      </ScrollView>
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
  return `${item.name}${v.label ? ` ${v.label}` : ''}, ${v.price} rupees, ${n} sold today`;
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
        accessibilityHint="Tap to add one sale. Press and hold to remove one."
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
              accessibilityHint="Tap to add one sale. Press and hold to remove one."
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
      accessibilityHint="Tap to add one sale. Press and hold to remove one."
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

  notice: { marginHorizontal: 10, marginBottom: 6, padding: 10, borderRadius: radius.sm, backgroundColor: colors.accent },
  noticeError: { backgroundColor: '#8A2B2B' },
  noticeText: { color: colors.onAccent, fontWeight: '700', fontSize: 13 },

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
});
