/** A span in the largest unit that reads as at least one: years, months or days. */
export function priceSpan(years: number): string {
  if (years >= 1) return `${years.toFixed(1)} years`;
  const months = Math.round(years * 12);
  if (months >= 1) return `${months} month${months === 1 ? "" : "s"}`;
  const days = Math.max(1, Math.round(years * 365.25));
  return `${days} day${days === 1 ? "" : "s"}`;
}
