import { CUT_OFF, keepsStorage, offerReload } from './tabs.js';

export const SOON = 60_000;
const RELOADED = 'slicc-reloaded:';
const DATABASE = 'slicc-os.connection';
const LOST = [...CUT_OFF, 'NotFoundError'];
const PAUSE = 250;
const TRIES = 40;
const AGAIN = {
  title: 'SLICC lost its files again',
  text: 'The browser cut this tab off from SLICC’s files again, just after the tab had reloaded for the same reason. Reload this page. If that doesn’t help, quit the browser and open SLICC again.',
};
const AWAY = {
  title: 'SLICC can’t reach its files',
  text: 'The browser cut this tab off from SLICC’s files, and they didn’t come back within 10 seconds. Wait a moment, then reload this page. If that doesn’t help, quit the browser and open SLICC again.',
};

async function look(storage) {
  const root = await storage.getDirectory();
  return root.getDirectoryHandle('os').then(
    () => 'installed',
    (error) => {
      if (error?.name === 'NotFoundError') return 'emptied';
      throw error;
    }
  );
}

function answers(storage, wait, pause) {
  return new Promise((resolve) => {
    wait.left = TRIES;
    let timer = null;
    const ask = () => {
      if (!wait.left) return resolve(null);
      wait.left -= 1;
      timer = setTimeout(ask, pause);
      look(storage).then(
        (found) => {
          clearTimeout(timer);
          resolve(found);
        },
        () => {}
      );
    };
    ask();
  });
}

export function watchStorage({
  root,
  install,
  win = globalThis,
  doc = win.document,
  idb = win.indexedDB,
  now = Date.now,
  pause = PAUSE,
}) {
  const started = now();
  const reloaded = win.name.startsWith(RELOADED);
  if (reloaded) win.name = win.name.slice(RELOADED.length);
  let ended = false;
  let listening = false;
  let leaving = null;
  let gone = false;
  let kernel = null;
  let box = null;

  const say = (words) => {
    box?.remove();
    box = offerReload({ doc, kind: 'lost', ...words });
  };
  const stop = () => {
    gone = true;
    const running = kernel;
    kernel = null;
    try {
      running?.terminate();
    } catch (error) {
      console.warn(`the kernel did not stop: ${error.message}`);
    }
  };
  const again = async () => {
    stop();
    if (leaving) return;
    leaving = {};
    const found = await answers(win.navigator.storage, leaving, pause);
    if (!found) {
      leaving = null;
      say(AWAY);
      return;
    }
    if (!win.name.startsWith(RELOADED)) win.name = `${RELOADED}${win.name}`;
    if (found === 'installed') win.location.reload();
    else install();
  };
  const lost = () => {
    stop();
    if (leaving) leaving.left = TRIES;
    if (ended || leaving) return;
    if (reloaded && now() - started < SOON) {
      ended = true;
      say(AGAIN);
    } else void again();
  };
  const check = () => keepsStorage(root, lost, LOST);

  function listen() {
    if (listening || ended) return;
    listening = true;
    const opening = idb.open(DATABASE);
    opening.addEventListener('error', () => {
      listening = false;
      void check();
    });
    opening.addEventListener('success', () => {
      const db = opening.result;
      const reopen = () => {
        listening = false;
        listen();
      };
      db.addEventListener('versionchange', () => {
        db.close();
        reopen();
      });
      db.addEventListener('close', async () => {
        if (await check()) reopen();
      });
    });
  }

  doc.addEventListener('visibilitychange', () => {
    if (doc.visibilityState !== 'visible') return;
    void check();
    listen();
  });
  listen();
  return {
    usable: () => keepsStorage(root, again),
    unlessLost: (ask) => async () => {
      try {
        if (!gone) return await ask();
      } catch (error) {
        if (!gone) throw error;
      }
      return new Promise(() => {});
    },
    runs(started) {
      kernel = started;
      if (gone) stop();
      return kernel;
    },
  };
}
