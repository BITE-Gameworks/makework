// Saves a name typed in a field. Left empty or refused, the field shows the saved name again.
export async function commitName(input: HTMLInputElement, saved: () => string, save: (name: string) => Promise<boolean>): Promise<void> {
  const name = input.value.trim();
  if (!name || name === saved() || !(await save(name))) input.value = saved();
}

// The number typed for a field, within its limits.
export const withinLimits = (value: number, { min, max }: { min?: number; max?: number }) =>
  Math.max(min ?? -Infinity, Math.min(max ?? Infinity, value));
