export const broke = () => {
  throw new TypeError('the panel broke');
};

export const warnings = (warned) => [
  ...new Set(warned.mock.calls.map(({ arguments: [line] }) => line)),
];

export const quiet = (t) => t.mock.method(console, 'warn', () => undefined);

export function memory(entries = {}) {
  const kept = new Map(Object.entries(entries));
  return {
    getItem: (key) => kept.get(key) ?? null,
    setItem: (key, value) => kept.set(key, String(value)),
    removeItem: (key) => kept.delete(key),
  };
}
