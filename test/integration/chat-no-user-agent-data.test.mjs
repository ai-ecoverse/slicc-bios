import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentUp, connectAccount, ready, shots } from './bios.mjs';
import { chrome, helpers, KEY, storageStub } from './chat-fixture.mjs';

test('a browser without userAgentData hears what it may do with seven’s files, and no advice for Chrome', {
  timeout: 30 * 60 * 1000,
}, async (t) => {
  const page = await chrome.page(t);
  await page.init(helpers);
  await page.init(storageStub);
  await page.init(() => {
    Object.defineProperty(Navigator.prototype, 'userAgentData', {
      configurable: true,
      get: () => undefined,
    });
  });
  await page.goto('/');
  await ready(page, undefined, { tools: false });
  await agentUp(page);
  await connectAccount(page, 'amazon-bedrock', KEY);
  await page.until(() =>
    document.querySelector('slicc-app').dock.api.panels.some((panel) => panel.id === 'chat:cone')
  );
  await page.evaluate(() => document.querySelector('slicc-app').show('chat'));
  await page.until(
    () => !!window.chatView() && !!window.deep(window.chatView().shadowRoot, 'textarea')
  );
  await page.evaluate(() => window.deep(window.chatView().shadowRoot, 'textarea').focus());
  await page.insert('Say hello');
  await page.enter();
  await page.until(() => !!window.storageNotice());
  const [notice] = await page.evaluate(() =>
    document.querySelector('slicc-app').model.notices.list()
  );
  assert.equal(
    notice.body,
    'This browser may clear SLICC’s files and chats when it needs the space.'
  );
  assert.deepEqual(notice.actions, [{ id: 'retry', label: 'Ask again' }]);
  assert.equal(
    await page.evaluate(() =>
      document
        .querySelector('slicc-app')
        .model.notices.act('storage', 'retry')
        .then(
          () => 'kept',
          (error) => error.message
        )
    ),
    'This browser still doesn’t promise to keep SLICC’s files.'
  );
  await shots(
    page,
    'storage-elsewhere',
    'chat',
    () => !!window.chatView() && !!window.storageNotice()
  );
  const refused = () => {
    const notice = !!window.chatView() && window.storageNotice();
    const said = notice && window.deep(notice, '[data-error] span')?.textContent;
    if (notice && !said) window.deep(notice, '[data-action="retry"]').click();
    return said;
  };
  assert.equal(
    await page.until(refused),
    'This browser still doesn’t promise to keep SLICC’s files.'
  );
  await shots(page, 'storage-elsewhere-retry', 'chat', refused);
});
