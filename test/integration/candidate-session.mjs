import { run, screen, shows } from './bios.mjs';

const LONG = 'abcdefghij'.repeat(30);
const answer = '$((40 + 2))';

const focus = (page) =>
  page.evaluate(() => {
    const { dock } = document.querySelector('slicc-app');
    dock
      .content(dock.api.panels.map(({ id }) => id).findLast((id) => id.startsWith('terminal:')))
      .screen.focus();
  });

const paste = (page, text) =>
  page.evaluate((text) => {
    let at = document.activeElement;
    while (at?.shadowRoot?.activeElement) at = at.shadowRoot.activeElement;
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', text);
    at.dispatchEvent(
      new ClipboardEvent('paste', {
        clipboardData,
        bubbles: true,
        cancelable: true,
        composed: true,
      })
    );
  }, text);

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const flat = (text) => text.replace(/\s+/g, '');

async function sees(page, pattern, ms = 60000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const text = await screen(page);
    const found = pattern.exec(text);
    if (found) return found;
    if (Date.now() > deadline)
      throw new Error(`${pattern} never showed: ${text.replace(/\s+/g, ' ').slice(0, 1500)}`);
    await pause(200);
  }
}

async function times(page, count, key, ...modifiers) {
  for (let i = 0; i < count; i++) await page.press(key, ...modifiers);
}

async function clean(page) {
  await run(page, 'clear; echo ready-$((50 + 2))');
  await shows(page, 'ready-52');
  await run(page, 'clear');
  await pause(300);
  await focus(page);
}

const STEPS = {
  'a line of 340 characters: edited at its start and end, and 15 characters deleted across the wrap':
    async (page) => {
      await page.insert(`printf %s ${LONG}${'z'.repeat(15)}`);
      await times(page, 15, 'Backspace');
      await page.insert(' | wc -c');
      await page.press('a', 'ctrl');
      await page.insert('echo start-$((1 + 1)); ');
      await page.press('e', 'ctrl');
      await page.insert(`; echo end-${answer}`);
      await pause(500);
      const whole = flat(await screen(page)).includes(flat(`${LONG} | wc -c; echo end-`));
      await page.enter();
      await shows(page, 'end-42');
      const text = await screen(page);
      return { whole, start: text.includes('start-2'), count: /\s300\s/.test(text) };
    },
  'the same long line taken from history with Up, changed in its middle': async (page) => {
    await run(page, `echo ${LONG}; echo one-${answer}`);
    await shows(page, 'one-42');
    await page.press('ArrowUp');
    await times(page, 12, 'ArrowLeft');
    await page.press('w', 'ctrl');
    await page.insert('two');
    await page.press('e', 'ctrl');
    await page.insert(`; echo done-${answer}`);
    await page.enter();
    await shows(page, 'done-42');
    const text = await screen(page);
    return ['one-42', 'two', 'done-42'].map((one) => [one, text.split(one).length - 1]);
  },
  'Ctrl-W, Ctrl-U and Ctrl-Y': async (page) => {
    await page.insert('echo one two');
    await page.press('w', 'ctrl');
    await page.insert(`three-${answer}`);
    await page.press('u', 'ctrl');
    await page.insert('true; ');
    await page.press('y', 'ctrl');
    await page.enter();
    await shows(page, 'one three-42');
    return 'one three-42';
  },
  'umlauts, a euro sign and an emoji typed, one deleted': async (page) => {
    await page.insert('echo "[ä€😀ö');
    await page.press('Backspace');
    await page.insert(`]${answer}"`);
    await page.enter();
    await shows(page, '[ä€😀]42');
    return '[ä€😀]42';
  },
  'Ctrl-R finds an earlier command': async (page) => {
    await run(page, `echo needle-${answer}`);
    await shows(page, 'needle-42');
    await run(page, 'clear; echo between');
    await shows(page, 'between');
    await page.press('r', 'ctrl');
    await page.insert('needle');
    await shows(page, 'reverse-i-search');
    await page.enter();
    await shows(page, 'needle-42');
    return 'needle-42';
  },
  'Tab completes a file, and lists two': async (page) => {
    await run(
      page,
      `mkdir -p /tmp/tab; echo content-${answer} > /tmp/tab/unique-name; touch /tmp/tab/pair-a /tmp/tab/pair-b; clear`
    );
    await page.insert('cat /tmp/tab/uni');
    await page.press('Tab');
    await shows(page, '/tmp/tab/unique-name');
    await page.enter();
    await shows(page, 'content-42');
    await page.insert('ls /tmp/tab/pa');
    await page.press('Tab');
    await shows(page, '/tmp/tab/pair-');
    await times(page, 2, 'Tab');
    await shows(page, 'pair-b');
    await page.press('c', 'ctrl');
    return 'completed and listed';
  },
  'Ctrl-C drops a line, and ends a program with 130': async (page) => {
    await page.insert('echo never-shown');
    await page.press('c', 'ctrl');
    await run(page, `echo after-${answer}`);
    await shows(page, 'after-42');
    await run(page, 'sleep 100');
    await pause(1000);
    await page.press('c', 'ctrl');
    await run(page, 'echo "status=$?."');
    await shows(page, 'status=130.');
    return 'status=130.';
  },
  'Ctrl-Z, bg to the end, then Ctrl-Z and fg': async (page) => {
    await run(page, `bash -c 'sleep 3; echo background-${answer}'`);
    await pause(1000);
    await page.press('z', 'ctrl');
    await shows(page, 'Stopped');
    await run(page, 'bg');
    await shows(page, 'background-42');
    await run(page, `clear; bash -c 'sleep 3; echo foreground-${answer}'`);
    await pause(1000);
    await page.press('z', 'ctrl');
    await shows(page, 'Stopped');
    await run(page, 'fg');
    await shows(page, 'foreground-42');
    await run(page, 'echo "jobs=$(jobs | wc -l | tr -d " ")."');
    await shows(page, 'jobs=0.');
    return 'jobs=0.';
  },
  'a resized window while a long line is edited': async (page) => {
    await run(page, 'clear; echo "cols=$COLUMNS."');
    const [, before] = await sees(page, /cols=(\d+)\./);
    await page.insert(`printf %s ${LONG}`);
    await page.send('Emulation.setDeviceMetricsOverride', {
      width: 900,
      height: 700,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await pause(2000);
    await page.insert('XYZ | wc -c');
    await page.press('a', 'ctrl');
    await page.insert('true; ');
    await page.press('e', 'ctrl');
    await pause(500);
    const whole = flat(await screen(page)).includes(flat(`true; printf %s ${LONG}XYZ | wc -c`));
    await page.insert(`; echo resized-${answer}`);
    await page.enter();
    await shows(page, 'resized-42');
    const count = /\s303\s/.test(await screen(page));
    await run(page, 'clear; echo "size=$COLUMNS,$(stty size | cut -d " " -f 2)."');
    const [, columns, stty] = await sees(page, /size=(\d+),(\d+)\./);
    await page.send('Emulation.clearDeviceMetricsOverride');
    await pause(2000);
    await focus(page);
    console.log(`candidate: columns ${before} -> ${columns}, stty ${stty}, line redrawn ${whole}`);
    return { whole, count, changed: before !== columns, agree: columns === stty };
  },
  'a paste of several lines waits for Enter, then runs whole': async (page) => {
    await paste(
      page,
      'echo first-$((1 + 1))\nfor i in 1 2; do\n  echo "loop-$i"\ndone\necho last-$((40 + 2))'
    );
    await shows(page, 'echo last-');
    await pause(1000);
    const waited = !(await screen(page)).includes('last-42');
    await page.enter();
    await shows(page, 'last-42');
    const text = await screen(page);
    return { waited, all: ['first-2', 'loop-1', 'loop-2'].every((one) => text.includes(one)) };
  },
  'a here-document and an open quote over several lines': async (page) => {
    await run(page, 'cat <<END');
    await shows(page, '> ');
    await run(page, `doc-${answer}`);
    await run(page, 'END');
    await shows(page, 'doc-42');
    await run(page, 'echo "open');
    await run(page, `close-${answer}"`);
    await shows(page, 'close-42');
    return 'doc-42 close-42';
  },
  '60 commands typed one after another, and history counts them': async (page) => {
    await run(page, 'history -c; clear');
    for (let i = 0; i < 60; i++) await run(page, `echo n-${i}`);
    await shows(page, 'n-59', 120000);
    await run(page, 'clear; echo "history=$(history | wc -l | tr -d " ")."');
    await shows(page, 'history=61.');
    return 'history=61.';
  },
  'a cone’s interactive shell: its prompt, history and Ctrl-C': async (page) => {
    await run(page, 'clear; sudo -u cone bash -i');
    await run(page, `echo up-${answer}`);
    await sees(page, /up-42/);
    const [, prompt] = await sees(page, /(\S+) echo up-/);
    await run(page, `echo "me=$(id -un) pwd=$PWD home=$HOME rc=$-"; echo cone-${answer}`);
    await shows(page, 'cone-42');
    const [me] = await sees(page, /me=cone \S+ \S+ rc=\S+/);
    await run(page, 'clear');
    await times(page, 2, 'ArrowUp');
    await page.enter();
    await shows(page, 'cone-42');
    await run(page, 'sleep 100');
    await pause(1000);
    await page.press('c', 'ctrl');
    await run(page, 'echo "status=$?."');
    await shows(page, 'status=130.');
    await run(page, 'exit');
    await run(page, 'echo "back=$(id -un)."');
    await shows(page, 'back=root.');
    return { prompt, me };
  },
  'startup files: ~/.bashrc in an interactive shell, ~/.bash_profile and /etc/profile.d in a login shell':
    async (page) => {
      await run(
        page,
        `cp ~/.bashrc /tmp/rc-before 2>/dev/null; echo 'RC=rc-${answer}' >> ~/.bashrc; echo 'LOGIN=login-${answer}' > ~/.bash_profile; echo 'ALL=all-${answer}' > /etc/profile.d/probe.sh; clear`
      );
      await run(page, `bash -ic 'echo "i=$RC,$LOGIN,$ALL."'; bash -lc 'echo "l=$RC,$LOGIN,$ALL."'`);
      const [, inner] = await sees(page, /i=([^$\s]*)\.\s/);
      const [, login] = await sees(page, /l=([^$\s]*)\.\s/);
      await run(page, 'rm ~/.bash_profile /etc/profile.d/probe.sh');
      return [inner, login];
    },
};

export async function session(page) {
  const seen = {};
  for (const [name, step] of Object.entries(STEPS)) {
    await clean(page);
    try {
      seen[name] = await step(page);
    } catch (error) {
      const text = await screen(page).catch(() => '');
      seen[name] = `FAILED: ${error.message.split('\n')[0]}`;
      console.log(`candidate: ${name}: ${error.message.slice(0, 300)}\n${text.slice(-1500)}`);
      await page.press('c', 'ctrl');
      await page.press('c', 'ctrl');
    }
    console.log(`candidate: ${name}: ${JSON.stringify(seen[name])}`);
  }
  return seen;
}
