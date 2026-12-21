/** Rupees with Indian digit grouping: 123456 -> "₹1,23,456". Prices are whole rupees. */
export function inr(amount: number): string {
  const n = Math.round(Number.isFinite(amount) ? amount : 0);
  let s = String(Math.abs(n));
  if (s.length > 3) {
    const last3 = s.slice(-3);
    const rest = s.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
    s = `${rest},${last3}`;
  }
  return `${n < 0 ? '-' : ''}₹${s}`;
}

export function newId(prefix = ''): string {
  return `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

export function errorMessage(e: unknown, fallback = 'Something went wrong.'): string {
  if (e instanceof Error && e.message) return e.message;
  return fallback;
}
