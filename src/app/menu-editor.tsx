import { useFocusEffect } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useState } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button } from '../components/ui';
import { groupMenu, loadMenu, saveItem, setItemActive, validateDraft, type ItemDraft } from '../db/menu';
import type { MenuItem, MenuSection } from '../db/types';
import { errorMessage, inr } from '../lib/format';
import { colors, radius } from '../theme';

interface PriceField {
  id?: string;
  label: string;
  text: string;
}

interface Form {
  id?: string;
  name: string;
  section: string;
  group: string;
  prices: PriceField[];
}

const SINGLE: PriceField[] = [{ label: '', text: '' }];
const HALF_FULL: PriceField[] = [
  { label: 'Half', text: '' },
  { label: 'Full', text: '' },
];

function toDraft(form: Form): ItemDraft {
  return {
    id: form.id,
    name: form.name,
    section: form.section,
    group: form.group,
    // Non-numeric input becomes NaN and is rejected by validateDraft.
    variants: form.prices.map((p) => ({ id: p.id, label: p.label, price: /^\d+$/.test(p.text.trim()) ? Number(p.text.trim()) : NaN })),
  };
}

export default function MenuEditorScreen() {
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();

  const [sections, setSections] = useState<MenuSection[]>([]);
  const [form, setForm] = useState<Form | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [listError, setListError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      // Featured items stay inside their group here; this is a list, not the tally layout.
      setSections(groupMenu(await loadMenu(db, { includeInactive: true }), { splitFeatured: false }));
      setListError(null);
    } catch (e) {
      setListError(errorMessage(e, 'Could not load the menu.'));
    }
  }, [db]);

  // Load when the screen is shown, the same way the tab screens do.
  useFocusEffect(
    useCallback(() => {
      void reload();
    }, [reload])
  );

  const openNew = () => {
    const first = sections[0];
    setFormError(null);
    setForm({ name: '', section: first?.name ?? '', group: first?.groups[0]?.name ?? '', prices: SINGLE });
  };

  const openEdit = (item: MenuItem) => {
    setFormError(null);
    setForm({
      id: item.id,
      name: item.name,
      section: item.section,
      group: item.group,
      prices: item.variants.map((v) => ({ id: v.id, label: v.label, text: String(v.price) })),
    });
  };

  const onSave = async () => {
    if (!form) return;
    const draft = toDraft(form);
    const problem = validateDraft(draft);
    if (problem) {
      setFormError(problem);
      return;
    }
    setSaving(true);
    try {
      await saveItem(db, draft);
      setForm(null);
      await reload();
    } catch (e) {
      setFormError(errorMessage(e, 'Could not save. Try again.'));
    } finally {
      setSaving(false);
    }
  };

  const onToggle = async (item: MenuItem, active: boolean) => {
    try {
      await setItemActive(db, item.id, active);
      await reload();
    } catch (e) {
      setListError(errorMessage(e, 'Could not update the item.'));
    }
  };

  const groupsInSection = sections.find((s) => s.name === form?.section)?.groups.map((g) => g.name) ?? [];

  return (
    <View style={styles.screen}>
      <ScrollView contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 96 }]}>
        <Text style={styles.help}>Tap an item to change its name or price. Switch an item off to hide it from the tally screen; its past sales are kept.</Text>
        {listError ? <Text style={styles.error}>{listError}</Text> : null}

        {sections.map((section) => (
          <View key={section.name} style={styles.section}>
            <Text style={styles.sectionTitle}>{section.name}</Text>
            {section.groups.map((group) => (
              <View key={group.name} style={styles.group}>
                <Text style={styles.groupTitle}>{group.name}</Text>
                {group.items.map((item) => (
                  <View key={item.id} style={[styles.row, !item.active && styles.rowHidden]}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Edit ${item.name}`}
                      onPress={() => openEdit(item)}
                      style={({ pressed }) => [styles.rowMain, pressed && styles.pressed]}
                    >
                      <Text style={styles.rowName}>{item.name}</Text>
                      <Text style={styles.rowPrice}>
                        {item.variants.map((v) => `${v.label ? `${v.label} ` : ''}${inr(v.price)}`).join('  ·  ')}
                        {item.active ? '' : '  ·  hidden'}
                      </Text>
                    </Pressable>
                    <Switch
                      accessibilityLabel={`Show ${item.name} on the tally screen`}
                      value={item.active}
                      onValueChange={(value) => void onToggle(item, value)}
                      trackColor={{ true: colors.accentDim, false: colors.border }}
                      thumbColor={item.active ? colors.accent : colors.textDim}
                    />
                  </View>
                ))}
              </View>
            ))}
          </View>
        ))}
      </ScrollView>

      <View style={[styles.footer, { paddingBottom: insets.bottom + 10 }]}>
        <Button label="+ Add item" onPress={openNew} />
      </View>

      <Modal visible={form !== null} animationType="slide" transparent onRequestClose={() => setForm(null)}>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={styles.modalWrap}>
          {form ? (
            <View style={[styles.sheet, { paddingBottom: insets.bottom + 14 }]}>
              <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.sheetContent}>
                <Text style={styles.sheetTitle}>{form.id ? 'Edit item' : 'New item'}</Text>

                <Text style={styles.label}>Name</Text>
                <TextInput
                  style={styles.input}
                  value={form.name}
                  onChangeText={(name) => setForm({ ...form, name })}
                  placeholder="e.g. Kurkure Momos"
                  placeholderTextColor={colors.textDim}
                  maxLength={40}
                  accessibilityLabel="Item name"
                />

                <Text style={styles.label}>Section</Text>
                <TextInput
                  style={styles.input}
                  value={form.section}
                  onChangeText={(section) => setForm({ ...form, section })}
                  placeholder="e.g. Momos"
                  placeholderTextColor={colors.textDim}
                  maxLength={30}
                  accessibilityLabel="Section"
                />
                <Choices
                  options={sections.map((s) => s.name)}
                  selected={form.section}
                  onPick={(section) =>
                    setForm({
                      ...form,
                      section,
                      group: sections.find((s) => s.name === section)?.groups[0]?.name ?? form.group,
                    })
                  }
                />

                <Text style={styles.label}>Group (column on the tally screen)</Text>
                <TextInput
                  style={styles.input}
                  value={form.group}
                  onChangeText={(group) => setForm({ ...form, group })}
                  placeholder="e.g. Veg Momos"
                  placeholderTextColor={colors.textDim}
                  maxLength={30}
                  accessibilityLabel="Group"
                />
                <Choices options={groupsInSection} selected={form.group} onPick={(group) => setForm({ ...form, group })} />

                {!form.id ? (
                  <>
                    <Text style={styles.label}>Pricing</Text>
                    <Choices
                      options={['One price', 'Half / Full']}
                      selected={form.prices.length === 1 ? 'One price' : 'Half / Full'}
                      onPick={(kind) => setForm({ ...form, prices: kind === 'One price' ? SINGLE : HALF_FULL })}
                    />
                  </>
                ) : null}

                <View style={styles.priceRow}>
                  {form.prices.map((p, i) => (
                    <View key={p.label || 'one'} style={styles.priceField}>
                      <Text style={styles.label}>{p.label ? `${p.label} price (₹)` : 'Price (₹)'}</Text>
                      <TextInput
                        style={styles.input}
                        value={p.text}
                        onChangeText={(text) =>
                          setForm({ ...form, prices: form.prices.map((x, k) => (k === i ? { ...x, text } : x)) })
                        }
                        keyboardType="number-pad"
                        placeholder="0"
                        placeholderTextColor={colors.textDim}
                        maxLength={6}
                        accessibilityLabel={p.label ? `${p.label} price in rupees` : 'Price in rupees'}
                      />
                    </View>
                  ))}
                </View>

                {formError ? (
                  <Text style={styles.error} accessibilityLiveRegion="polite">
                    {formError}
                  </Text>
                ) : null}

                <Button label="Save" onPress={() => void onSave()} loading={saving} />
                <Button label="Cancel" variant="secondary" onPress={() => setForm(null)} disabled={saving} />
              </ScrollView>
            </View>
          ) : null}
        </KeyboardAvoidingView>
      </Modal>
    </View>
  );
}

function Choices({ options, selected, onPick }: { options: string[]; selected: string; onPick: (value: string) => void }) {
  if (options.length === 0) return null;
  return (
    <View style={styles.choices}>
      {options.map((option) => {
        const active = option === selected;
        return (
          <Pressable
            key={option}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            onPress={() => onPick(option)}
            style={[styles.choice, active && styles.choiceActive]}
          >
            <Text style={[styles.choiceText, active && styles.choiceTextActive]}>{option}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  pressed: { opacity: 0.6 },
  content: { padding: 10, gap: 12 },
  help: { color: colors.textDim, fontSize: 13, lineHeight: 19 },
  error: { color: colors.danger, fontSize: 14, lineHeight: 20, fontWeight: '600' },

  section: { gap: 8 },
  sectionTitle: { color: colors.accent, fontSize: 18, fontWeight: '900', textTransform: 'uppercase', letterSpacing: 1 },
  group: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  groupTitle: { color: colors.textDim, fontSize: 12, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 0.8, marginBottom: 2 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 52 },
  rowHidden: { opacity: 0.55 },
  rowMain: { flex: 1, paddingVertical: 6 },
  rowName: { color: colors.text, fontSize: 15, fontWeight: '700' },
  rowPrice: { color: colors.textDim, fontSize: 13, marginTop: 1 },

  footer: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: 10,
    paddingTop: 10,
    backgroundColor: colors.bg,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },

  modalWrap: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.6)' },
  sheet: {
    maxHeight: '92%',
    backgroundColor: colors.surface,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderWidth: 1,
    borderColor: colors.border,
  },
  sheetContent: { padding: 16, gap: 8 },
  sheetTitle: { color: colors.text, fontSize: 20, fontWeight: '900', marginBottom: 4 },
  label: { color: colors.textDim, fontSize: 12, fontWeight: '700', marginTop: 6 },
  input: {
    minHeight: 48,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceAlt,
    color: colors.text,
    paddingHorizontal: 12,
    fontSize: 16,
  },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  choice: {
    minHeight: 36,
    justifyContent: 'center',
    paddingHorizontal: 12,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: colors.border,
  },
  choiceActive: { backgroundColor: colors.accent, borderColor: colors.accent },
  choiceText: { color: colors.text, fontSize: 13, fontWeight: '700' },
  choiceTextActive: { color: colors.onAccent },
  priceRow: { flexDirection: 'row', gap: 10 },
  priceField: { flex: 1, gap: 8 },
});
