const EXACT = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

function parts(version) {
  const [main, ...rest] = version.split('-');
  return { main: main.split('.').map(Number), pre: rest.length ? rest.join('-').split('.') : [] };
}

function compareIds(a, b) {
  const numeric = /^\d+$/.test(a) && /^\d+$/.test(b);
  if (numeric) return Number(a) - Number(b);
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compare(a, b) {
  const x = parts(a);
  const y = parts(b);
  for (let i = 0; i < 3; i++) {
    const d = (x.main[i] ?? 0) - (y.main[i] ?? 0);
    if (d) return Math.sign(d);
  }
  if (!x.pre.length || !y.pre.length) return Math.sign(y.pre.length - x.pre.length);
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    if (x.pre[i] === undefined) return -1;
    if (y.pre[i] === undefined) return 1;
    const d = compareIds(x.pre[i], y.pre[i]);
    if (d) return Math.sign(d);
  }
  return 0;
}

function triple(version) {
  const [main] = version.split('-');
  return main.split('.').map(Number);
}

function filled(partial) {
  const parts = partial.split('-')[0].split('.');
  const pre = partial.includes('-') ? partial.slice(partial.indexOf('-')) : '';
  return { parts: parts.length, version: `${[0, 1, 2].map((i) => parts[i] ?? 0).join('.')}${pre}` };
}

function bump(version, at) {
  const next = triple(version).map((part, i) => (i < at ? part : i === at ? part + 1 : 0));
  return `${next.join('.')}-0`;
}

function comparators(token) {
  if (token === '*' || token === 'x' || token === '') return [];
  const match = token.match(/^(\^|~|>=|<=|>|<|=)?v?(\d+(?:\.\d+){0,2}(?:-[0-9A-Za-z.-]+)?)$/);
  if (!match) return null;
  const [, op = '=', raw] = match;
  const { parts, version } = filled(raw);
  if (op === '^') {
    const [major, minor] = triple(version);
    const at = major > 0 || parts === 1 ? 0 : minor > 0 || parts === 2 ? 1 : 2;
    return [
      ['>=', version],
      ['<', bump(version, at)],
    ];
  }
  if (op === '~') {
    return [
      ['>=', version],
      ['<', bump(version, parts === 1 ? 0 : 1)],
    ];
  }
  if (op === '=' && parts < 3) {
    return [
      ['>=', version],
      ['<', bump(version, parts - 1)],
    ];
  }
  if (op === '<=' && parts < 3) return [['<', bump(version, parts - 1)]];
  if (op === '>' && parts < 3) return [['>=', bump(version, parts - 1)]];
  return [[op, version]];
}

const CHECKS = {
  '=': (d) => d === 0,
  '>=': (d) => d >= 0,
  '<=': (d) => d <= 0,
  '>': (d) => d > 0,
  '<': (d) => d < 0,
};

export function satisfies(version, range) {
  if (typeof range !== 'string' || !EXACT.test(version)) return false;
  return range.split('||').some((set) => {
    const tokens = set.trim().split(/\s+/).filter(Boolean);
    const all = [];
    for (const token of tokens.length ? tokens : ['*']) {
      const found = comparators(token);
      if (!found) return false;
      all.push(...found);
    }
    return all.every(([op, at]) => CHECKS[op](compare(version, at)));
  });
}
