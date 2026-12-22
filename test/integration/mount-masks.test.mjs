import assert from 'node:assert/strict';
import { test } from 'node:test';
import { KEY } from '../../src/seed/mounts.js';
import { memoryStorage, seven } from './crest-folders-fixture.mjs';

test('a picked folder saved with the old umask 002, 000 or none comes back with 007, a mask someone chose stays, and a linked folder gets none', async (t) => {
  const saved = {
    '/mnt/old': { umask: '002' },
    '/mnt/older': { umask: '000' },
    '/mnt/plain': {},
    '/mnt/chosen': { umask: '022' },
    '/mnt/files': { umask: '002', fmask: '113' },
    '/mnt/dirs': { umask: '002', dmask: '022' },
  };
  const remembered = Object.entries(saved).map(([target, options]) => ({
    type: 'fsa',
    source: 'none',
    target,
    options: { ...options, uid: '1000', gid: '1000' },
  }));
  const linked = {
    type: 'hostfs',
    source: 'laptop/proj',
    target: '/mnt/linked',
    options: { umask: '002' },
  };
  const storage = memoryStorage({ [KEY]: JSON.stringify([...remembered, linked]) });
  const { kernel, folders } = await seven(t, {
    storage,
    scope: new EventTarget(),
    points: [...Object.keys(saved), '/mnt/linked'],
  });
  await folders.restore();

  const masks = Object.fromEntries(
    (await kernel.mounts())
      .filter(({ target }) => target.startsWith('/mnt/'))
      .map(({ target, options }) => [
        target,
        Object.fromEntries(Object.entries(options).filter(([name]) => name.endsWith('mask'))),
      ])
  );
  assert.deepEqual(masks, {
    '/mnt/old': { umask: '007' },
    '/mnt/older': { umask: '007' },
    '/mnt/plain': { umask: '007' },
    '/mnt/chosen': { umask: '022' },
    '/mnt/files': { umask: '002', fmask: '113' },
    '/mnt/dirs': { umask: '002', dmask: '022' },
    '/mnt/linked': {},
  });
});
