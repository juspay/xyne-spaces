/** A number from the environment; the default when it is empty, not a number or below `min`. */
export function numberSetting(name: string, fallback: number, min = 1): number {
  const raw = process.env[name]?.trim();
  const value = Number(raw);
  return raw && Number.isFinite(value) && value >= min ? value : fallback;
}
