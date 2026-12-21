// Colours borrowed from the printed menu: near-black board, yellow brush accents.
export const colors = {
  bg: '#12100E',
  surface: '#1E1B18',
  surfaceAlt: '#2A2622',
  border: '#3A342E',
  accent: '#F7B500',
  accentDim: '#7A5E10',
  text: '#FFF6DE',
  textDim: '#B9AE98',
  onAccent: '#17130B',
  veg: '#3DBE5B',
  nonVeg: '#E5484D',
  danger: '#FF7A7A',
} as const;

export const radius = { sm: 8, md: 12, lg: 16 } as const;

/** Green/red dot colour for a group such as "Veg Momos" / "Non-Veg Burgers". */
export function dietColor(groupName: string): string | null {
  if (/non[\s-]?veg/i.test(groupName)) return colors.nonVeg;
  if (/veg/i.test(groupName)) return colors.veg;
  return null;
}
