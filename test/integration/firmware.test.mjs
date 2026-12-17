import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import { boot } from './bios.mjs';
import { launch, RELEASE } from './chrome.mjs';

const chrome = await launch({ tools: false });
after(() => chrome.close());

const { version } = JSON.parse(await readFile(new URL('../../package.json', import.meta.url)));
const [, served] = RELEASE;
const [, year, month, day] = served.match(/^SLICC_BIOS_DATE=(\d{4})-(\d{2})-(\d{2})$/m);
const [major, minor] = version.split('.');
const ID = '/sys/class/dmi/id';

async function sh(page, line, user) {
  await page.until(() => typeof globalThis.sliccKernelClient === 'function');
  return page.evaluate(
    async ([line, user]) => {
      globalThis.firmwareClient ??= await globalThis.sliccKernelClient();
      const options = user === 'root' ? { cwd: '/' } : { cwd: `/home/${user}`, user };
      const { status, stdout, stderr } = await globalThis.firmwareClient.run(
        ['bash', '-c', line],
        options
      );
      return { status, out: (stdout ?? '').trimEnd(), err: (stderr ?? '').trim() };
    },
    [line, user]
  );
}

test('seven names its BIOS the Linux way: cat /sys/class/dmi/id/bios_version prints the version in the BIOS package’s package.json, the other DMI fields name ai-ecoverse, SLICC and the release, and /etc/os-release says SLICC and the same version, read-only for every user', {
  timeout: 10 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  await page.init('() => { globalThis.sliccKernelDebug = true; }');
  await boot(page, undefined, { tools: false });

  for (const user of ['cone', 'root']) {
    const dmi = await sh(
      page,
      [
        `cat ${ID}/bios_version`,
        `cat ${ID}/bios_vendor ${ID}/bios_date ${ID}/bios_release`,
        `cat ${ID}/sys_vendor ${ID}/product_name`,
        `stat -c '%U %a' ${ID}/bios_version`,
      ].join('\n'),
      user
    );
    assert.deepEqual(
      dmi,
      {
        status: 0,
        out: [
          version,
          'ai-ecoverse',
          `${month}/${day}/${year}`,
          `${Number(major)}.${Number(minor)}`,
          'ai-ecoverse',
          'SLICC',
          'root 444',
        ].join('\n'),
        err: '',
      },
      user
    );

    const release = await sh(
      page,
      [
        '. /etc/os-release && echo "$NAME $ID $VERSION_ID"',
        'readlink /etc/os-release',
        "stat -L -c '%U %a' /etc/os-release",
      ].join('\n'),
      user
    );
    assert.deepEqual(
      release,
      {
        status: 0,
        out: [`SLICC slicc ${version}`, '/opt/slicc/os-release', 'root 644'].join('\n'),
        err: '',
      },
      user
    );

    const refused = await sh(
      page,
      [
        `echo x > ${ID}/bios_version || echo sys-refused`,
        'echo x >> /opt/slicc/os-release || echo release-refused',
        'n=0; while IFS= read -r line; do case $line in VERSION_ID=*) n=$((n + 1)) ;; esac; done < /etc/os-release; echo $n',
      ].join('\n'),
      user
    );
    assert.equal(refused.out, 'sys-refused\nrelease-refused\n1', `${user}: ${refused.err}`);
  }
  assert.deepEqual(page.errors, []);
});
