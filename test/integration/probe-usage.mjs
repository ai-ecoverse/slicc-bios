import { spawn } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism, cpus, loadavg, totalmem } from 'node:os';
import { env } from 'node:process';

const read = (path) => {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
};

const stat = () => {
  const fields = read('/proc/stat').split('\n')[0].trim().split(/\s+/).slice(1).map(Number);
  const idle = (fields[3] ?? 0) + (fields[4] ?? 0);
  return { idle, total: fields.reduce((a, b) => a + b, 0) };
};

const meminfo = () => {
  const info = Object.fromEntries(
    read('/proc/meminfo')
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [key, value] = line.split(':');
        return [key, Number.parseInt(value, 10) * 1024];
      })
  );
  return { used: (info.MemTotal ?? 0) - (info.MemAvailable ?? 0), total: info.MemTotal ?? 0 };
};

const group = () => ({
  memory: Number(read('/sys/fs/cgroup/memory.current')) || 0,
  cpu: Number(/usage_usec (\d+)/.exec(read('/sys/fs/cgroup/cpu.stat'))?.[1] ?? 0),
});

const processes = () => {
  let chrome = 0;
  let node = 0;
  try {
    for (const pid of readdirSync('/proc').filter((name) => /^\d+$/.test(name))) {
      const comm = read(`/proc/${pid}/comm`).trim();
      if (/chrome/.test(comm)) chrome += 1;
      if (comm === 'node') node += 1;
    }
  } catch {}
  return { chrome, node };
};

const started = Date.now();
const first = { stat: stat(), group: group() };
let last = first.stat;
const samples = [];
const sample = () => {
  const now = stat();
  const busy = now.total > last.total ? 1 - (now.idle - last.idle) / (now.total - last.total) : 0;
  last = now;
  const mem = meminfo();
  const cg = group();
  samples.push({
    t: Math.round((Date.now() - started) / 1000),
    busy: Math.round(busy * 1000) / 1000,
    load: loadavg()[0],
    used: mem.used,
    cgroup: cg.memory,
    ...processes(),
  });
};
const timer = setInterval(sample, 2000);

const [command, ...args] = process.argv.slice(2);
const child = spawn(command, args, { stdio: 'inherit' });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
child.on('exit', (code, signal) => {
  clearInterval(timer);
  sample();
  const wall = (Date.now() - started) / 1000;
  const end = group();
  const peak = (key) => Math.max(0, ...samples.map((s) => s[key]));
  const mean = (key) => samples.reduce((a, s) => a + s[key], 0) / Math.max(1, samples.length);
  const summary = {
    shard: env.SHARD,
    run: env.SLICC_TEST_SHARD ?? '',
    runner: env.RUNNER_NAME,
    cpus: cpus().length,
    parallelism: availableParallelism(),
    memTotal: totalmem(),
    meminfoTotal: meminfo().total,
    wall,
    busyPeak: peak('busy'),
    busyMean: Math.round(mean('busy') * 1000) / 1000,
    loadPeak: peak('load'),
    usedPeak: peak('used'),
    cgroupPeak: Number(read('/sys/fs/cgroup/memory.peak')) || peak('cgroup'),
    cgroupCpuSeconds: (end.cpu - first.group.cpu) / 1e6,
    chromePeak: peak('chrome'),
    nodePeak: peak('node'),
    code,
    signal,
  };
  console.log(`probe-usage: ${JSON.stringify(summary)}`);
  try {
    mkdirSync('junit', { recursive: true });
    writeFileSync(
      `junit/usage-${env.SHARD ?? 'x'}-${env.SLICC_TEST_SHARD ?? 'first'}.json`,
      JSON.stringify({ summary, samples })
    );
  } catch {}
  process.exit(code ?? 1);
});
