export function requiredAt<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) {
    throw new Error(`internal: no item at index ${index} of ${items.length}`);
  }
  return item;
}
