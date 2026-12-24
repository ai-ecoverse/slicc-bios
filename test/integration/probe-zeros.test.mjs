import { after, test } from 'node:test';
import { boot } from './bios.mjs';
import { launch } from './chrome.mjs';

const chrome = await launch({ tools: false, timeout: 120000 });
after(() => chrome.close());

const LINE = '0123456789abcdef';
const WRITERS = {
  'a new file each time': `i=0; while [ ! -e stop ]; do i=$((i+1)); rm -f f; printf '${LINE}\\n' > f; done; echo $i`,
  'the same file, truncated': `i=0; while [ ! -e stop ]; do i=$((i+1)); printf '${LINE}\\n' > f; done; echo $i`,
  'lines appended': `i=0; while [ ! -e stop ]; do i=$((i+1)); [ $((i % 200)) = 0 ] && : > f; printf '${LINE}\\n' >> f; done; echo $i`,
  'one program, many appends': `i=0; exec 5> f; while [ ! -e stop ]; do i=$((i+1)); printf '${LINE}\\n' >&5; [ $((i % 500)) = 0 ] && { exec 5>&-; exec 5> f; }; done; echo $i`,
  'a copy of 3 MB': `head -c 3000000 /dev/zero | tr '\\0' x > big; i=0; while [ ! -e stop ]; do i=$((i+1)); rm -f f; cat big > f; done; echo $i`,
};
const READER = `n=0; bad=0; while [ ! -e stop ]; do if [ -e f ]; then while IFS= read -r x; do n=$((n+1)); [ "$x" = '${LINE}' ] || { bad=$((bad+1)); printf 'odd %q\\n' "\${x:0:60}"; }; done < f; fi 2>/dev/null; done; echo "$n lines, $bad wrong"`;

async function race([writer, reader, seconds, big]) {
  const client = await globalThis.sliccKernelClient();
  const dir = `/tmp/zeros-${Math.random().toString(36).slice(2, 8)}`;
  await client.fs.mkdir(dir, { recursive: true });
  const bash = (script) =>
    client.run(['bash', '-c', script], { cwd: dir }).then(({ status, stdout, stderr }) => ({
      status,
      out: `${stdout}${stderr}`.trim().slice(-600),
    }));
  const running = [bash(writer), ...(big ? [] : [bash(reader), bash(reader)])];
  const found = { opfs: [0, 0, null], client: [0, 0, null] };
  const note = (kind, text) => {
    found[kind][0] += text.length > 0;
    if (!text.includes('\0')) return;
    found[kind][1] += 1;
    found[kind][2] ??=
      `${text.length} long, ${text.split('\0').length - 1} zeros, ends ${JSON.stringify(text.slice(-4))}`;
  };
  let on = true;
  const loop = async (kind, read) => {
    while (on) {
      const text = await read().catch(() => '');
      note(kind, text);
      if (!text) await new Promise((next) => setTimeout(next, 0));
    }
  };
  const names = dir.split('/').filter(Boolean);
  const direct = async () => {
    let at = await navigator.storage.getDirectory();
    for (const name of names) at = await at.getDirectoryHandle(name);
    return (await (await at.getFileHandle('f')).getFile()).text();
  };
  const loops = [
    loop('opfs', direct),
    loop('opfs', direct),
    loop('client', () => client.fs.readText(`${dir}/f`)),
    loop('client', () => client.fs.readText(`${dir}/f`)),
  ];
  await new Promise((next) => setTimeout(next, seconds * 1000));
  await client.fs.writeFile(`${dir}/stop`, '');
  on = false;
  await Promise.all(loops);
  return { found, programs: await Promise.all(running) };
}

test('who sees zeros in a file a program is writing', { timeout: 14 * 60 * 1000 }, async (t) => {
  const page = await chrome.page(t);
  await page.init('() => { globalThis.sliccKernelDebug = true; }');
  await boot(page, undefined, { tools: false });
  for (const [name, writer] of Object.entries(WRITERS)) {
    const seen = await page.evaluate(race, [writer, READER, 60, name.includes('3 MB')]);
    console.log(`probe-zeros: ${name}: ${JSON.stringify(seen)}`);
  }
});
