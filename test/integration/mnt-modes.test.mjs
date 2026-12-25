import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boot, ready, run, screen, shows, ui } from './bios.mjs';
import { launch } from './chrome.mjs';

async function opened(t, { debug = false } = {}) {
  const chrome = await launch();
  t.after(() => chrome.close());
  const page = await chrome.page(t);
  await ui(page);
  if (debug) await page.init('() => { globalThis.sliccKernelDebug = true; }');
  await page.init(() => {
    window.filesPanel = () => document.querySelector('slicc-app').dock.content('files').shadowRoot;
    window.showDirectoryPicker = async () => {
      const root = await navigator.storage.getDirectory();
      const tmp = await root.getDirectoryHandle('tmp', { create: true });
      return tmp.getDirectoryHandle('picked', { create: true });
    };
  });
  return page;
}

async function said(page, command, mark) {
  await run(page, `clear; ${command}; echo ${mark}-$((40 + 2))`);
  await shows(page, `${mark}-42`);
  return (await screen(page)).replace(/\s+/g, ' ');
}

async function approve(page) {
  const [approval] = await page.until(() => {
    const list = document.querySelector('slicc-app').model.approvals.list();
    return list.length ? list : null;
  });
  await page.until((id) => {
    const find = (root) => {
      const found = root.querySelector('slicc-approvals');
      if (found) return found;
      for (const element of root.querySelectorAll('*')) {
        const inner = element.shadowRoot && find(element.shadowRoot);
        if (inner) return inner;
      }
      return null;
    };
    const list = document.querySelector('slicc-app').model.approvals.list();
    if (!list.some((item) => item.id === id)) return true;
    const dialog = find(document)?.shadowRoot?.querySelector(`dialog[data-approval="${id}"]`);
    dialog?.querySelector('[data-action="full-command"][aria-expanded="false"]')?.click();
    dialog?.querySelector('[data-command], [data-summary]')?.scrollIntoView({ block: 'end' });
    dialog?.querySelector('[data-action="once"]')?.click();
    return false;
  }, approval.id);
  return approval;
}

test('on a fresh profile /mnt is root:cone 0750 and stays so after a cone’s sudo mkdir -p at umask 077, and a Files panel mount is the cone’s: it and a scoop read and write it, nobody is refused both, root writes, and the ejected mount point stays the cone’s', async (t) => {
  const page = await opened(t, { debug: true });
  await boot(page);
  assert.equal(await page.evaluate(() => document.documentElement.dataset.users), 'enforce');

  await run(
    page,
    "clear; cd /tmp; sudo -u cone bash -c 'umask 077; sudo mkdir -p /mnt/x'; echo made=$?; stat -c 'at %n %a %U' /mnt /mnt/x; echo sudo-$((40 + 2))"
  );
  const approval = await approve(page);
  assert.equal(approval.command, '/usr/bin/mkdir -p /mnt/x');
  await shows(page, 'sudo-42');
  const made = (await screen(page)).replace(/\s+/g, ' ');
  assert.match(made, /made=0/);

  await page.until(() => !!window.filesPanel().querySelector('[data-action="mount-folder"]'));
  await page.evaluate(() =>
    window.filesPanel().querySelector('[data-action="mount-folder"]').click()
  );
  await page.until(() =>
    document.querySelector('slicc-app').model.files.mounts().includes('/mnt/picked')
  );
  const used = await said(
    page,
    "grep ' /mnt/picked ' /proc/mounts; stat -c 'point %a %u %g' /mnt/picked; sudo -u cone sh -c 'echo from-cone > /mnt/picked/cone.txt && ls /mnt/picked'; echo cone=$?; sudo -u nobody sh -c 'echo x > /mnt/picked/nobody.txt'; echo nobody=$?; test -e /mnt/picked/nobody.txt || echo no-nobody-file; echo from-root > /mnt/picked/root.txt; echo root=$?",
    'used'
  );
  assert.match(used, /umask=007/);
  assert.doesNotMatch(used, /umask=000/);
  assert.match(used, /cone=0/);
  assert.match(used, /cone\.txt/);
  assert.match(used, /point 770 1000 1000/);
  assert.match(used, /Permission denied/);
  assert.doesNotMatch(used, /nobody=0/);
  assert.match(used, /no-nobody-file/);
  assert.match(used, /root=0/);
  await page.evaluate(() => globalThis.sliccAgentSource().users.add({ name: 'scoop-share' }));
  const read = await said(
    page,
    "sudo -u nobody cat /mnt/picked/cone.txt 2>&1 | grep -c 'Permission denied' | sed 's/^/refused=/'; sudo -u scoop-share sh -c 'cat /mnt/picked/cone.txt && echo from-scoop > /mnt/picked/cone.txt'; echo scoop=$?; cat /mnt/picked/cone.txt",
    'read'
  );
  assert.match(read, /refused=1 from-cone scoop=0 from-scoop/);
  const layout = await said(page, "stat -c 'at %n %a %U %G' /mnt /mnt/x", 'layout');
  assert.match(layout, /at \/mnt 750 root cone/);
  assert.match(layout, /at \/mnt\/x 700 root root/);

  await page.until(
    () => !!window.filesPanel().querySelector('[data-action="eject"][data-path="/mnt/picked"]')
  );
  await page.evaluate(() =>
    window.filesPanel().querySelector('[data-action="eject"][data-path="/mnt/picked"]').click()
  );
  await page.until(() => document.querySelector('slicc-app').model.files.mounts().length === 0);
  assert.match(
    await said(page, "stat -c 'ejected %a %U %G' /mnt/picked", 'ejected'),
    /ejected 755 cone cone/
  );
  assert.deepEqual(page.errors, []);
});

test('a personal cone and scoop the agent adds join group cone, and deviceGroups keeps them after reload', async (t) => {
  const page = await opened(t, { debug: true });
  await boot(page);
  await page.evaluate(() =>
    globalThis.sliccAgentSource().users.add({ name: 'cone-2', groups: [] })
  );
  await page.evaluate(() => globalThis.sliccAgentSource().users.add({ name: 'scoop-share' }));
  const members = async () =>
    page.evaluate(async () => {
      const cone = (await globalThis.sliccAgentSource().groups.list()).find(
        (group) => group.name === 'cone'
      );
      return [...(cone?.members ?? [])].sort();
    });
  assert.deepEqual(
    (await members()).filter((name) => name === 'cone-2' || name === 'scoop-share'),
    ['cone-2', 'scoop-share']
  );
  const ids = await said(
    page,
    "c2=$(id -nG cone-2 | tr ' ' '\\n' | grep -cx cone); sc=$(id -nG scoop-share | tr ' ' '\\n' | grep -cx cone); echo c2=$c2 sc=$sc",
    'joined'
  );
  assert.match(ids, /c2=1/);
  assert.match(ids, /sc=1/);
  await page.evaluate(() => globalThis.sliccAgentSource().groups.removeMember('cone', 'cone-2'));
  await page.evaluate(() =>
    globalThis.sliccAgentSource().groups.removeMember('cone', 'scoop-share')
  );
  assert.deepEqual(
    (await members()).filter((name) => name === 'cone-2' || name === 'scoop-share'),
    []
  );
  await page.reload();
  await ready(page);
  assert.deepEqual(
    (await members()).filter((name) => name === 'cone-2' || name === 'scoop-share'),
    ['cone-2', 'scoop-share']
  );
  assert.deepEqual(page.errors, []);
});

test('an existing /mnt of root’s becomes root:cone 0750 once at the next boot, one an admin closed or opened since stays, and a new one is closed', async (t) => {
  const page = await opened(t, { debug: true });
  await boot(page);
  const laid = '/var/lib/slicc/mnt-agents';
  const earlier = `rm -f ${laid}; date > /var/lib/slicc/mnt-mode; chown root:root /mnt`;
  const rebooted = async (before, mark) => {
    await said(page, before, mark);
    await page.reload();
    await ready(page);
    const after = `stat -c 'at %a %U %G' /mnt; test -s ${laid} && echo laid`;
    const layout = await said(page, after, `${mark}-after`);
    const agentsOnly = await page.evaluate(() =>
      globalThis.sliccAgentSource().supports('mounts-agents-only')
    );
    return `${layout} agents-only=${agentsOnly}`;
  };
  const existing = await rebooted(`${earlier}; chmod 755 /mnt`, 'existing');
  assert.match(existing, /at 750 root cone laid.*agents-only=true/);
  assert.match(
    await rebooted('chmod 755 /mnt', 'admin'),
    /at 755 root cone laid.*agents-only=false/
  );
  assert.match(
    await rebooted(`${earlier}; chmod 700 /mnt`, 'shut'),
    /at 700 root root laid.*agents-only=true/
  );
  assert.match(
    await rebooted('rmdir /mnt/* /mnt; echo gone', 'gone'),
    /at 750 root cone.*agents-only=true/
  );
  assert.match(
    await rebooted('mkdir -p /srv; mv /mnt /srv/; ln -s /srv/mnt /mnt', 'linked'),
    /at 777 root root.*agents-only=false/
  );
  assert.deepEqual(page.errors, []);
});

const GUEST = 'guest-0123456789';

test('a folder under /mnt is open to agents only, and SLICC says where to mount one that every user could open', async (t) => {
  const page = await opened(t, { debug: true });
  await boot(page);
  await page.evaluate(
    (name) => globalThis.sliccAgentSource().users.add({ name, homeMode: 0o700, umask: 0o077 }),
    GUEST
  );
  const mounted = await said(
    page,
    'mkdir -p /tmp/picked /mnt/x /usr/srv/x; echo hello > /tmp/picked/a.txt; mount -t fsa none /mnt/x; echo x=$?; mount -t fsa none /usr/srv/x 2> /dev/null; echo srv=$?; ln -s /usr/srv/x /mnt/way; for at in /mnt/../usr/srv/x /mnt/way /usr/srv/x/ x; do (cd /usr/srv && mount -t fsa none $at 2> /dev/null); echo to-$?; done; mount -t fsa -o umask=007 none /mnt/way; echo shut=$?',
    'mounted'
  );
  assert.match(mounted, /x=0 srv=[1-9]\d* (to-[1-9]\d* ){4}shut=0/);
  await page.until(() =>
    document
      .querySelector('slicc-app')
      .model.notices.list()
      .some(({ body }) =>
        body.startsWith(
          'Every user could open the folder at /usr/srv/x. Mount it under /mnt, which only agents can open'
        )
      )
  );
  await page.until(() => {
    const { files } = document.querySelector('slicc-app').model;
    return files.needsFolder().includes('/mnt/x') && files.mounts().includes('/usr/srv/x');
  });
  assert.equal(
    await page.evaluate(() =>
      document.querySelector('slicc-app').model.files.mountFolder('/mnt/x')
    ),
    '/mnt/x'
  );
  await said(
    page,
    "rm -f /tmp/sits; sudo -u cone bash -c 'cd /mnt/x; exec 9< a.txt; echo $$ > /tmp/sits; sleep 600' & until [ -s /tmp/sits ]; do sleep 0.1; done",
    'sits'
  );
  const reach = (user, mark) =>
    said(
      page,
      `p=/proc/$(cat /tmp/sits); for at in /mnt/x/a.txt $p/root/mnt/x/a.txt $p/cwd/a.txt $p/fd/9; do sudo -u ${user} cat $at > /tmp/got 2> /dev/null; r=$?; echo got-$(cat /tmp/got)-$r; done; sudo -u ${user} ls /mnt/x > /dev/null 2>&1; echo list=$?`,
      mark
    );
  const cone = await reach('cone', 'agents');
  assert.match(
    cone,
    /got-hello-0 got-hello-0 got--1 got--1 list=0/,
    'a cone follows /proc/<pid>/root here, but bash follows cwd and fd of another program for nobody'
  );
  const guest = await reach(GUEST, 'guests');
  assert.match(guest, /(got--1 ){4}list=[1-9]/);
  assert.deepEqual(page.errors, []);
});
