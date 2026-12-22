import Ionicons from '@expo/vector-icons/Ionicons';
import { useFocusEffect } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { BarChart, type Bar } from '../../components/BarChart';
import { Card } from '../../components/ui';
import { getInsights, type Insights, type ItemStat } from '../../db/insights';
import { dayKey, formatDay, hourLabel, parseDay, periodRange, shiftPeriod, type PeriodMode } from '../../lib/date';
import { inr } from '../../lib/format';
import { colors, radius } from '../../theme';

const MODES: { key: PeriodMode; label: string }[] = [
  { key: 'day', label: 'Day' },
  { key: 'week', label: 'Week' },
  { key: 'month', label: 'Month' },
];

export default function InsightsScreen() {
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();

  const [mode, setMode] = useState<PeriodMode>('day');
  const [anchor, setAnchor] = useState(dayKey());
  const [data, setData] = useState<Insights | null>(null);
  const [error, setError] = useState<string | null>(null);

  const range = periodRange(mode, anchor);
  const today = dayKey();
  const isCurrent = range.from <= today && today <= range.to;

  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      setError(null);
      getInsights(db, range.from, range.to)
        .then((result) => {
          if (!cancelled) setData(result);
        })
        .catch(() => {
          if (!cancelled) setError('Could not load insights. Close the app fully, open it again and retry.');
        });
      return () => {
        cancelled = true;
      };
    }, [db, range.from, range.to])
  );

  const fresh = data && data.from === range.from && data.to === range.to ? data : null;

  return (
    <View style={[styles.screen, { paddingTop: insets.top }]}>
      <View style={styles.segment}>
        {MODES.map((m) => (
          <Pressable
            key={m.key}
            accessibilityRole="button"
            accessibilityState={{ selected: mode === m.key }}
            onPress={() => {
              setMode(m.key);
              setAnchor(dayKey()); // switching view always returns to the current period
            }}
            style={[styles.segmentItem, mode === m.key && styles.segmentActive]}
          >
            <Text style={[styles.segmentText, mode === m.key && styles.segmentTextActive]}>{m.label}</Text>
          </Pressable>
        ))}
      </View>

      <View style={styles.periodRow}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Previous ${mode}`}
          onPress={() => setAnchor(shiftPeriod(mode, anchor, -1))}
          style={({ pressed }) => [styles.arrow, pressed && styles.pressed]}
        >
          <Ionicons name="chevron-back" size={22} color={colors.text} />
        </Pressable>
        <Text style={styles.periodLabel}>
          {isCurrent && mode === 'day' ? `Today · ${range.label}` : range.label}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Next ${mode}`}
          accessibilityState={{ disabled: isCurrent }}
          disabled={isCurrent}
          onPress={() => setAnchor(shiftPeriod(mode, anchor, 1))}
          style={({ pressed }) => [styles.arrow, isCurrent && styles.arrowDisabled, pressed && styles.pressed]}
        >
          <Ionicons name="chevron-forward" size={22} color={colors.text} />
        </Pressable>
      </View>

      <ScrollView contentContainerStyle={styles.content}>
        {error ? <Text style={styles.error}>{error}</Text> : null}
        {!error && !fresh ? <ActivityIndicator color={colors.accent} style={styles.loading} /> : null}
        {fresh && fresh.qty === 0 ? <Text style={styles.empty}>No sales recorded for this period.</Text> : null}
        {fresh && fresh.qty > 0 ? <Report data={fresh} mode={mode} /> : null}
      </ScrollView>
    </View>
  );
}

function Report({ data, mode }: { data: Insights; mode: PeriodMode }) {
  const hours = hourBars(data);
  const peakHour = data.byHour.reduce((best, h) => (h.revenue > best.revenue ? h : best), data.byHour[0]);
  const peakDay = data.byDay.reduce((best, d) => (d.revenue > best.revenue ? d : best), data.byDay[0]);
  const dayBars: Bar[] = data.byDay.map((d) => ({
    key: d.day,
    label: mode === 'week' ? formatDay(d.day).slice(0, 3) : String(parseDay(d.day).getDate()),
    value: d.revenue,
  }));

  return (
    <>
      <View style={styles.stats}>
        <Stat label="Total sales" value={inr(data.revenue)} highlight />
        <Stat label="Items sold" value={String(data.qty)} />
        {mode !== 'day' ? (
          <Stat label="Avg per open day" value={inr(data.revenue / Math.max(1, data.activeDays))} />
        ) : null}
      </View>

      {/* Sales made before the app tracked orders have none, so this row only shows once there are orders. */}
      {data.orders > 0 ? (
        <View style={styles.stats}>
          <Stat label="Orders" value={String(data.orders)} />
          <Stat label="Avg per order" value={inr(data.orderRevenue / data.orders)} />
          <Stat label="Items / order" value={itemsPerOrder(data)} />
        </View>
      ) : null}

      <Card title="By section">
        {data.bySection.map((s) => (
          <View key={s.section} style={styles.sectionRow}>
            <View style={styles.rowTop}>
              <Text style={styles.rowName}>{s.section}</Text>
              <Text style={styles.rowValue}>
                {inr(s.revenue)} · {s.qty} sold · {Math.round((s.revenue / data.revenue) * 100)}%
              </Text>
            </View>
            <View style={styles.track}>
              <View style={[styles.fill, { width: `${Math.max(2, (s.revenue / data.revenue) * 100)}%` }]} />
            </View>
          </View>
        ))}
      </Card>

      <Card title="Busy hours">
        <BarChart data={hours} />
        <Text style={styles.caption}>
          Busiest: {hourLabel(peakHour.hour)}–{hourLabel((peakHour.hour + 1) % 24)} · {inr(peakHour.revenue)} ·{' '}
          {peakHour.qty} sold
        </Text>
      </Card>

      {mode !== 'day' ? (
        <Card title={mode === 'week' ? 'Sales by day' : 'Sales by date'}>
          <BarChart data={dayBars} />
          <Text style={styles.caption}>
            Best day: {formatDay(peakDay.day)} · {inr(peakDay.revenue)} · {peakDay.qty} sold
          </Text>
        </Card>
      ) : null}

      <Card title="Best sellers">
        {data.best.map((item, i) => (
          <ItemRow key={item.itemId} rank={i + 1} item={item} />
        ))}
      </Card>

      {data.worst.length > 0 ? (
        <Card title="Slowest sellers">
          {data.worst.map((item) => (
            <ItemRow key={item.itemId} item={item} />
          ))}
        </Card>
      ) : null}

      <Card title="All items sold">
        {data.byItem.map((item) => (
          <ItemRow key={item.itemId} item={item} showSplit />
        ))}
      </Card>

      {data.unsold.length > 0 ? (
        <Card title={`Not sold (${data.unsold.length})`}>
          <Text style={styles.unsold}>{data.unsold.join(' · ')}</Text>
        </Card>
      ) : null}
    </>
  );
}

function itemsPerOrder(data: Insights): string {
  // Only items that belong to an order; older sales without one are left out of the average.
  const items = data.orderQty / data.orders;
  return Number.isInteger(items) ? String(items) : items.toFixed(1);
}

/** Trim the 24-hour series to the hours the stall was actually selling, with an hour of padding. */
function hourBars(data: Insights): Bar[] {
  const active = data.byHour.filter((h) => h.qty > 0).map((h) => h.hour);
  let start = Math.max(0, Math.min(...active) - 1);
  let end = Math.min(23, Math.max(...active) + 1);
  while (end - start < 5) {
    if (start > 0) start--;
    if (end - start < 5 && end < 23) end++;
  }
  return data.byHour.slice(start, end + 1).map((h) => ({ key: String(h.hour), label: hourLabel(h.hour), value: h.revenue }));
}

function Stat({ label, value, highlight = false }: { label: string; value: string; highlight?: boolean }) {
  return (
    <View style={styles.stat}>
      <Text style={styles.statLabel} numberOfLines={1}>
        {label}
      </Text>
      <Text style={[styles.statValue, highlight && { color: colors.accent }]} numberOfLines={1} adjustsFontSizeToFit>
        {value}
      </Text>
    </View>
  );
}

function ItemRow({ item, rank, showSplit = false }: { item: ItemStat; rank?: number; showSplit?: boolean }) {
  const split = item.variants.filter((v) => v.label);
  return (
    <View style={styles.itemRow}>
      {rank ? <Text style={styles.rank}>{rank}</Text> : null}
      <View style={styles.itemMain}>
        <Text style={styles.rowName}>{item.name}</Text>
        {showSplit && split.length > 0 ? (
          <Text style={styles.split}>{split.map((v) => `${v.label} × ${v.qty}`).join('  ·  ')}</Text>
        ) : null}
      </View>
      <Text style={styles.qty}>{item.qty === 0 ? 'Not sold' : `× ${item.qty}`}</Text>
      <Text style={styles.revenue}>{item.qty === 0 ? '' : inr(item.revenue)}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  pressed: { opacity: 0.6 },

  segment: {
    flexDirection: 'row',
    margin: 10,
    marginBottom: 6,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 3,
  },
  segmentItem: { flex: 1, minHeight: 40, alignItems: 'center', justifyContent: 'center', borderRadius: radius.sm },
  segmentActive: { backgroundColor: colors.accent },
  segmentText: { color: colors.textDim, fontWeight: '800', fontSize: 14 },
  segmentTextActive: { color: colors.onAccent },

  periodRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 6 },
  arrow: { width: 48, height: 44, alignItems: 'center', justifyContent: 'center' },
  arrowDisabled: { opacity: 0.25 },
  periodLabel: { flex: 1, textAlign: 'center', color: colors.text, fontSize: 16, fontWeight: '800' },

  content: { padding: 10, paddingBottom: 28, gap: 10 },
  loading: { marginTop: 40 },
  empty: { color: colors.textDim, textAlign: 'center', marginTop: 40, fontSize: 15 },
  error: { color: colors.danger, textAlign: 'center', marginTop: 40, fontSize: 14, lineHeight: 20 },

  stats: { flexDirection: 'row', gap: 8 },
  stat: {
    flex: 1,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 12,
    gap: 4,
  },
  statLabel: { color: colors.textDim, fontSize: 11, fontWeight: '700' },
  statValue: { color: colors.text, fontSize: 24, fontWeight: '900' },

  sectionRow: { gap: 5 },
  rowTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 },
  rowName: { color: colors.text, fontSize: 14, fontWeight: '700', flexShrink: 1 },
  rowValue: { color: colors.textDim, fontSize: 12 },
  track: { height: 8, borderRadius: 4, backgroundColor: colors.surfaceAlt, overflow: 'hidden' },
  fill: { height: 8, borderRadius: 4, backgroundColor: colors.accent },

  caption: { color: colors.textDim, fontSize: 12 },

  itemRow: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 34 },
  rank: { width: 18, color: colors.accent, fontSize: 15, fontWeight: '900' },
  itemMain: { flex: 1 },
  split: { color: colors.textDim, fontSize: 12, marginTop: 1 },
  qty: { color: colors.text, fontSize: 14, fontWeight: '700' },
  revenue: { width: 68, textAlign: 'right', color: colors.accent, fontSize: 14, fontWeight: '800' },

  unsold: { color: colors.textDim, fontSize: 13, lineHeight: 20 },
});
