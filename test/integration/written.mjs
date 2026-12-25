const look = async ([path, empty]) => {
  const names = path.split('/').filter(Boolean);
  const name = names.pop();
  try {
    let dir = await navigator.storage.getDirectory();
    for (const part of names) dir = await dir.getDirectoryHandle(part);
    const text = await (await (await dir.getFileHandle(name)).getFile()).text();
    const whole = !text.includes('\0') && (empty || text !== '');
    globalThis.writtenSaw = JSON.stringify(text.slice(-300));
    return whole && { text };
  } catch (error) {
    globalThis.writtenSaw = `${error.name}: ${error.message}`;
    return empty && error.name === 'NotFoundError' && { text: null };
  }
};

async function whole(page, path, ms, empty) {
  const wait = ms ? page.within.bind(page, ms) : page.until;
  try {
    return (await wait(look, [path, empty])).text;
  } catch (error) {
    const saw = await page.evaluate(() => globalThis.writtenSaw).catch(() => 'no answer');
    throw new Error(
      `${path} wasn't written${ms ? ` within ${ms} ms` : ''}, last saw ${saw}: ${error.message.split('\n')[0]}`
    );
  }
}

export const written = (page, path, ms) => whole(page, path, ms, false);

export const textOf = (page, path, ms = 30000) => whole(page, path, ms, true);
