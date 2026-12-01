export function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) {
    deepFreeze((value as Record<string, unknown>)[key]);
  }
  return value;
}

/** Freeze a detached copy of the store's arrays and records, leaving scalar values and callbacks intact. */
export function freezeSnapshot<T>(value: T, seen = new WeakMap<object, object>()): T {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) return value;
  const existing = seen.get(value);
  if (existing) return existing as T;
  const copy = Array.isArray(value) ? new Array(value.length) : {};
  seen.set(value, copy);
  for (const [key, item] of Object.entries(value)) {
    Object.defineProperty(copy, key, { value: freezeSnapshot(item, seen), enumerable: true });
  }
  return Object.freeze(copy) as T;
}
