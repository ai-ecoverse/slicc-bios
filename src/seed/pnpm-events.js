export const REPORTER = '--reporter=ndjson';
const KEPT = 8192;
const LINE = 1024 * 1024;
const BIG = 5 * 1024 * 1024;
const QUIET = 1000;
const REDRAW = 250;
const COUNTS = {
  resolved: 'resolved',
  found_in_store: 'reused',
  fetched: 'downloaded',
  imported: 'added',
};
const KINDS = { dev: 'devDependencies', optional: 'optionalDependencies' };
const LOCKFILE = {
  started: 'Verifying lockfile against supply-chain policies...',
  cached: 'Lockfile passes supply-chain policies',
  done: 'Lockfile passes supply-chain policies',
  failed: 'Lockfile failed supply-chain policy check',
};
const UNRESOLVED = 'Lockfile is up to date, resolution step is skipped';

const OUTAGE =
  /ERR_PNPM_(?:\w*NETWORK\w*|META_FETCH_FAIL|FETCH_(?:429|5\d\d))\b|\b(?:ECONN\w+|ENOTFOUND|ETIMEDOUT|EAI_AGAIN)\b/;
const ABSENT = /ERR_PNPM_FETCH_404|ERR_PNPM_NO_MATCHING_VERSION|returned HTTP 404 for/;
const UNRESOLVABLE = /^Failed to resolve ((@?[^@\s]+)@.*)$/m;
const NEEDED_BY = /^This error happened while installing the dependencies of (@?[^@\s]+)@/m;
const TARBALL = /https?:\/\/\S+?\/((?:@[^/\s]+(?:\/|%2f))?[^/\s@]+)\/-\/[^/\s]+\.tgz/i;

export function outage(failure) {
  if (!OUTAGE.test(failure)) return null;
  const status = /ERR_PNPM_FETCH_(429|5\d\d)\b/.exec(failure)?.[1] ?? null;
  const code = /\b(?:ECONN\w+|ENOTFOUND|ETIMEDOUT|EAI_AGAIN)\b/.exec(failure)?.[0] ?? null;
  return { status, code };
}

export function blamed(failure) {
  if (OUTAGE.test(failure)) return null;
  const absent = ABSENT.test(failure);
  const [, spec, name] = UNRESOLVABLE.exec(failure) ?? [];
  if (spec) return { name: NEEDED_BY.exec(failure)?.[1] ?? name, spec, absent };
  const tarball = TARBALL.exec(failure)?.[1].replace(/%2f/i, '/');
  return tarball ? { name: tarball, spec: tarball, absent } : null;
}

const tail = (text) => text.slice(-KEPT);
const sum = (items, key) => items.reduce((total, item) => total + item[key], 0);

function size(bytes) {
  let [amount, unit] = [bytes, 'B'];
  for (const next of ['kB', 'MB', 'GB']) {
    if (amount < 1000) break;
    [amount, unit] = [amount / 1000, next];
  }
  return `${amount.toFixed(2)} ${unit}`;
}

function lasted(ms) {
  if (ms < 1000) return `${ms}ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${Number(seconds.toFixed(1))}s`;
  return `${Math.floor(seconds / 60)}m ${Math.floor(seconds % 60)}s`;
}

const counted = ({ resolved, reused, downloaded, added }) =>
  `Progress: resolved ${resolved}, reused ${reused}, downloaded ${downloaded}, added ${added}`;

const downloading = (name, { done, total }) =>
  `Downloading ${name}: ${size(done)}/${size(total)}${done === total ? ', done' : ''}`;

function changed({ added = 0, removed = 0 }) {
  if (!added && !removed) return 'Already up to date';
  return `Packages:${added ? ` +${added}` : ''}${removed ? ` -${removed}` : ''}`;
}

function summary(roots) {
  roots.sort((a, b) => (a.name < b.name ? -1 : 1));
  return [...Map.groupBy(roots, ({ kind }) => kind)]
    .map(([kind, list]) => `\n${kind}:\n${list.map(({ line }) => line).join('\n')}\n`)
    .join('');
}

function skipped({ reason, package: it, details }) {
  if (reason === 'fetch_failure')
    return `[WARN] ${it.id} is an optional dependency that could not be fetched. Excluding it from installation.\n${details}`;
  if (reason !== 'resolution_failure') return null;
  return `info: ${it.name}@${it.bareSpecifier} is an optional dependency that could not be resolved. Excluding it from installation.`;
}

function script({ depPath, stage, script: command, line, exitCode }) {
  const at = `${depPath} ${stage}`;
  if (command !== undefined) return `${at}$ ${command}`;
  if (line !== undefined) return `${at}: ${line}`;
  return `${at}: ${exitCode ? `Failed with exit code ${exitCode}` : 'Done'}`;
}

function lines(take) {
  let rest = '';
  let lost = false;
  const read = (chunk) => {
    const found = (rest + chunk).split('\n');
    rest = found.pop();
    if (lost && found.length) {
      found.shift();
      lost = false;
    }
    if (lost || rest.length > LINE) {
      lost = true;
      rest = '';
    }
    return found.map(take).includes(true);
  };
  return { read, end: () => rest && read('\n') };
}

export function follow(cwd) {
  const counts = { resolved: 0, reused: 0, downloaded: 0, added: 0 };
  const downloads = new Map();
  const stats = {};
  const left = [];
  let [log, failure, held] = ['', '', ''];
  let [roots, deprecated] = [[], []];
  let [now, wrote, drawn] = [0, 0, 0];

  const quiet = () => now - wrote < QUIET;

  const release = (...said) => {
    const text = said.filter(Boolean).join('\n');
    held = '';
    return text;
  };

  const told = {
    'pnpm:progress': ({ status }) => {
      if (!Object.hasOwn(COUNTS, status)) return null;
      counts[COUNTS[status]] += 1;
      return quiet() ? null : counted(counts);
    },
    'pnpm:fetching-progress': ({ status, packageId, size: total, downloaded }) => {
      if (status === 'started') {
        if (!(total >= BIG)) return null;
        downloads.set(packageId, { done: 0, total });
        return downloading(packageId, { done: 0, total });
      }
      const item = downloads.get(packageId);
      if (!item) return null;
      item.done = downloaded;
      return quiet() && downloaded !== item.total ? null : downloading(packageId, item);
    },
    'pnpm:stage': ({ stage }) => {
      if (stage === 'importing_done')
        return Object.values(counts).some(Boolean) ? `${counted(counts)}, done` : null;
      if (stage !== 'resolution_done' || !deprecated.length) return null;
      const names = deprecated.sort().join(', ');
      const line = `[WARN] ${deprecated.length} deprecated subdependencies found: ${names}`;
      deprecated = [];
      return line;
    },
    'pnpm:stats': ({ prefix, added, removed }) => {
      if (prefix !== cwd) return null;
      Object.assign(stats, added === undefined ? { removed } : { added });
      return Object.keys(stats).length === 2 ? changed(stats) : null;
    },
    'pnpm:root': ({ added, removed }) => {
      const { name, version, dependencyType } = added ?? removed;
      roots.push({
        name,
        kind: KINDS[dependencyType] ?? 'dependencies',
        line: [added ? '+' : '-', name, version].filter(Boolean).join(' '),
      });
      return null;
    },
    'pnpm:summary': () => {
      const said = summary(roots);
      roots = [];
      return release(held, said);
    },
    'pnpm:request-retry': ({ method, url, error, attempt, maxRetries, timeout }) =>
      `[WARN] ${method} ${url} error (${error.message}) — ${attempt}\nWill retry in ${lasted(timeout)}. ${maxRetries - attempt} retries left.`,
    'pnpm:deprecation': ({ pkgName, pkgVersion, depth }) => {
      if (depth) deprecated.push(`${pkgName}@${pkgVersion}`);
      return depth ? null : `[WARN] deprecated ${pkgName}@${pkgVersion}`;
    },
    'pnpm:peer-dependency-issues': () =>
      '[WARN] Issues with peer dependencies found. Run "pnpm peers check" to list them.',
    'pnpm:lockfile-verification': ({ status }) =>
      status === 'started' ? LOCKFILE.started : release(LOCKFILE[status], held),
    'pnpm:execution-time': ({ startedAt, endedAt }) =>
      release(held, `Done in ${lasted(endedAt - startedAt)}`),
    'pnpm:skipped-optional-dependency': (event) => {
      left.push({ name: event.package.name, reason: event.reason });
      return skipped(event);
    },
    'pnpm:lifecycle': script,
  };

  const other = ({ level, code, message, prefix = cwd }) => {
    if (!message || level === 'debug') return null;
    if (level === 'warn') return `[WARN] ${message}`;
    if (level !== 'error') {
      if (prefix !== cwd) return null;
      if (message !== UNRESOLVED) return message;
      held = message;
      return null;
    }
    failure = tail(`${failure}${code ? `${code}  ` : ''}${message}\n`);
    return null;
  };

  const add = (line) => {
    log = tail(`${log}${line}\n`);
    return true;
  };

  const event = (line) => {
    try {
      const said = JSON.parse(line);
      now = said.time ?? now;
      const text = (Object.hasOwn(told, said.name) ? told[said.name] : other)(said);
      if (text) wrote = now;
      if (!text && now - drawn < REDRAW) return false;
      drawn = now;
      return text ? add(text) : true;
    } catch {
      return false;
    }
  };

  const reader = (plain) => lines((line) => (line.startsWith('{"') ? event(line) : plain(line)));
  const stdout = reader(add);
  const stderr = reader((line) => {
    failure = tail(`${failure}${line}\n`);
    return false;
  });

  function progress() {
    const { resolved, reused, downloaded, added } = counts;
    if (added) return { phase: 'link', done: added, total: Math.max(resolved, added) };
    const items = [...downloads.values()];
    const finished = items.filter((item) => item.done === item.total).length;
    const done = Math.max(reused + downloaded, finished);
    const total = Math.max(resolved, done, items.length);
    if (!total) return null;
    if (!items.length) return { phase: 'download', done, total };
    const bytes = { done: sum(items, 'done'), total: sum(items, 'total') };
    return { phase: 'download', done, total, bytes };
  }

  return {
    stdout: stdout.read,
    stderr: stderr.read,
    end() {
      stdout.end();
      stderr.end();
      return { log: tail(log + failure), failure: failure.trim(), left };
    },
    state: () => ({ progress: progress(), log }),
  };
}
