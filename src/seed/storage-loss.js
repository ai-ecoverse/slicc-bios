import { keepsStorage, offerReload } from './tabs.js';

export const SOON = 60_000;
const RELOADED = 'slicc-reloaded:';
const DATABASE = 'slicc-os.connection';
const TITLE = 'SLICC lost its files again';
const TEXT =
  'The browser cut this tab off from SLICC’s files again, just after the tab had reloaded for the same reason. Your files are still there. Reload this page. If that doesn’t help, quit the browser and open SLICC again.';

export function watchStorage({
  root,
  reload,
  win = globalThis,
  doc = win.document,
  idb = win.indexedDB,
  now = Date.now,
}) {
  const started = now();
  const reloaded = win.name.startsWith(RELOADED);
  if (reloaded) win.name = win.name.slice(RELOADED.length);
  let ended = false;
  let listening = false;

  const again = () => {
    ended = true;
    if (!win.name.startsWith(RELOADED)) win.name = `${RELOADED}${win.name}`;
    reload();
  };
  const lost = () => {
    if (ended) return;
    ended = true;
    if (reloaded && now() - started < SOON)
      offerReload({ doc, kind: 'lost', title: TITLE, text: TEXT });
    else again();
  };
  const check = () => keepsStorage(root, lost);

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
  return { usable: () => keepsStorage(root, again) };
}
