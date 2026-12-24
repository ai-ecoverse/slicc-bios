export const SHORTEST = 20;

const pieces = (text) =>
  Array.from({ length: Math.max(0, text.length - SHORTEST + 1) }, (_, at) =>
    text.slice(at, at + SHORTEST)
  );

function forms(key) {
  const bytes = Buffer.from(key);
  const inside = [0, 1, 2].map((before) =>
    Buffer.concat([Buffer.alloc(before), bytes])
      .toString('base64')
      .replace(/=+$/, '')
      .slice(before ? 4 : 0, -2)
  );
  const url = inside.map((text) => text.replaceAll('+', '-').replaceAll('/', '_'));
  return [key, encodeURIComponent(key), bytes.toString('hex'), ...inside, ...url];
}

export function secret(key) {
  if (typeof key !== 'string' || key.length < SHORTEST) throw new Error('there is no key');
  const known = new Set(forms(key).flatMap(pieces));
  const at = (text, from) => known.has(text.slice(from, from + SHORTEST));
  return {
    holds(text) {
      for (let from = 0; from + SHORTEST <= text.length; from += 1) if (at(text, from)) return true;
      return false;
    },
    clean(text) {
      let kept = '';
      let from = 0;
      while (from < text.length) {
        if (at(text, from)) {
          while (at(text, from + 1)) from += 1;
          kept += '[key]';
          from += SHORTEST;
        } else {
          kept += text[from];
          from += 1;
        }
      }
      return kept;
    },
  };
}
