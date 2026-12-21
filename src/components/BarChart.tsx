import { StyleSheet, Text, View } from 'react-native';

import { colors } from '../theme';

export interface Bar {
  key: string;
  label: string;
  value: number;
}

/** Plain-View bar chart: no chart library to install or keep compatible. */
export function BarChart({ data, height = 110 }: { data: Bar[]; height?: number }) {
  const max = Math.max(0, ...data.map((d) => d.value));
  // Show roughly 8 axis labels however many bars there are.
  const labelStep = Math.max(1, Math.ceil(data.length / 8));

  return (
    <View accessible accessibilityRole="image" accessibilityLabel={describe(data)}>
      <View style={[styles.bars, { height }]}>
        {data.map((d) => {
          const peak = max > 0 && d.value === max;
          return (
            <View key={d.key} style={styles.slot}>
              <View
                style={[
                  styles.bar,
                  {
                    height: max > 0 && d.value > 0 ? Math.max(4, (d.value / max) * height) : 2,
                    backgroundColor: d.value === 0 ? colors.border : peak ? colors.accent : colors.accentDim,
                  },
                ]}
              />
            </View>
          );
        })}
      </View>
      {/* Each label spans `labelStep` bars so text like "6pm" isn't squeezed into one thin slot. */}
      <View style={styles.labels}>
        {data
          .filter((_, i) => i % labelStep === 0)
          .map((d, n) => (
            <Text
              key={d.key}
              style={[styles.label, { flex: Math.min(labelStep, data.length - n * labelStep) }]}
              numberOfLines={1}
            >
              {d.label}
            </Text>
          ))}
      </View>
    </View>
  );
}

function describe(data: Bar[]): string {
  const top = data.reduce<Bar | null>((best, d) => (d.value > (best?.value ?? 0) ? d : best), null);
  return top ? `Bar chart. Highest: ${top.label}.` : 'Bar chart with no data.';
}

const styles = StyleSheet.create({
  bars: { flexDirection: 'row', alignItems: 'flex-end' },
  slot: { flex: 1, justifyContent: 'flex-end', paddingHorizontal: 1 },
  bar: { borderTopLeftRadius: 3, borderTopRightRadius: 3 },
  labels: { flexDirection: 'row', marginTop: 4 },
  label: { color: colors.textDim, fontSize: 10, paddingLeft: 1 },
});
