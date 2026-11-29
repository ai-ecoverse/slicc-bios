import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { boot, run, screen } from './bios.mjs';
import { debug, NEEDS_TARBALL, patchedKernel, sh } from './boxes.mjs';
import { launch } from './chrome.mjs';
import { DEMO, laps, pipeline, prepare, timed, WIN64 } from './polyglot-assets.mjs';

const prepared = await prepare();
const { assets } = prepared;
const chrome = await launch({ timeout: 600000, roots: [...prepared.roots, ['/', 'src/']] });
after(() => chrome.close());

const FINAL = /^200 \d+ bytes$/;
const WAITING = {
  windows: !assets.windows && 'waiting for the Windows box (Boxedwine thread)',
  darwin: !assets.darwin && 'waiting for the Darwin box (kido thread)',
};

async function terminal(page) {
  await page.evaluate(() => {
    const { dock } = document.querySelector('slicc-app');
    const id = dock.api.panels
      .map((panel) => panel.id)
      .findLast((id) => id.startsWith('terminal:'));
    dock.api.getPanel(id)?.api.setActive();
    document.querySelector('slicc-app').show?.(id);
  });
}

function screencast(page) {
  const frames = [];
  const off = chrome.cdp.on(({ method, params }) => {
    if (method !== 'Page.screencastFrame') return;
    frames.push({ at: params.metadata.timestamp, data: params.data });
    void page.send('Page.screencastFrameAck', { sessionId: params.sessionId }).catch(() => {});
  });
  const started = page.send('Page.startScreencast', {
    format: 'jpeg',
    quality: 70,
    maxWidth: 1280,
    maxHeight: 800,
  });
  return {
    async stop(file) {
      await started;
      await page.send('Page.stopScreencast').catch(() => {});
      off();
      if (frames.length < 2) return null;
      const scratch = await mkdtemp(join(tmpdir(), 'polyglot-cast-'));
      try {
        const list = [];
        for (const [i, frame] of frames.entries()) {
          const name = join(scratch, `${String(i).padStart(5, '0')}.jpg`);
          await writeFile(name, Buffer.from(frame.data, 'base64'));
          const next = frames[i + 1]?.at ?? frame.at + 2;
          list.push(`file '${name}'`, `duration ${Math.max(0.04, next - frame.at).toFixed(3)}`);
        }
        list.push(`file '${join(scratch, `${String(frames.length - 1).padStart(5, '0')}.jpg`)}'`);
        await writeFile(join(scratch, 'list.txt'), `${list.join('\n')}\n`);
        const gif = `${file}.gif`;
        await ffmpeg([
          '-y',
          '-f',
          'concat',
          '-safe',
          '0',
          '-i',
          join(scratch, 'list.txt'),
          '-vf',
          'fps=8,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=96[p];[b][p]paletteuse',
          gif,
        ]);
        await ffmpeg([
          '-y',
          '-f',
          'concat',
          '-safe',
          '0',
          '-i',
          join(scratch, 'list.txt'),
          '-vf',
          'fps=15,scale=1280:-2',
          '-pix_fmt',
          'yuv420p',
          `${file}.mp4`,
        ]);
        return { frames: frames.length, gif, mp4: `${file}.mp4` };
      } finally {
        await rm(scratch, { recursive: true, force: true });
      }
    },
  };
}

function ffmpeg(args) {
  return new Promise((resolve) => {
    const child = spawn('ffmpeg', ['-loglevel', 'error', ...args], { stdio: 'ignore' });
    child.on('error', () => resolve(false));
    child.on('exit', (code) => resolve(code === 0));
  });
}

async function finished(page, marker, ms) {
  await page.within(
    ms,
    (marker) => {
      const { dock } = document.querySelector('slicc-app');
      const id = dock.api.panels
        .map((panel) => panel.id)
        .findLast((id) => id.startsWith('terminal:'));
      const text = dock.content(id).screen.textContent;
      const at = text.lastIndexOf(marker);
      return at >= 0 && /real\s+\d+m[\d.]+s/.test(text.slice(at));
    },
    marker
  );
  const text = await screen(page);
  return text.slice(text.lastIndexOf(marker));
}

async function demo(t, bins, { warm64 = false } = {}) {
  const page = await chrome.page(t);
  await page.init(debug);
  await patchedKernel(chrome);
  await boot(page);
  await page.evaluate(() => {
    location.hash = 'demo=polyglot';
  });
  const seeded = await page.within(300000, async () => {
    const result = await globalThis.sliccPolyglotDemo?.();
    return result ?? false;
  });
  t.diagnostic(`#demo=polyglot seeded ${seeded.files.join(', ')} in ${seeded.ms} ms`);
  const listed = await sh(page, `ls -l ${DEMO}`);
  t.diagnostic(listed.stdout.trim());

  if (warm64) {
    const began = Date.now();
    await page.evaluate(() => {
      globalThis.sliccWin64Warm = globalThis.sliccWindows.box.win64.ready({ uid: 0 }).then(
        () => 'ok',
        (error) => String(error?.message ?? error)
      );
    });
    const warmed = await page.within(600000, () =>
      Promise.race([
        globalThis.sliccWin64Warm,
        new Promise((resolve) => setTimeout(resolve, 1000, null)),
      ])
    );
    assert.equal(warmed, 'ok');
    t.diagnostic(`win64 box ready in ${Date.now() - began} ms`);
  }
  const legs = pipeline(bins);
  const cold = await sh(page, timed(legs), DEMO);
  const coldLaps = laps(cold.stderr);
  t.diagnostic(`cold: ${cold.ms} ms, legs ${JSON.stringify(coldLaps)}`);
  assert.match(cold.stdout.trim(), FINAL, `${cold.stdout}\n${cold.stderr}`);
  assert.deepEqual(
    coldLaps.map((lap) => lap.status),
    [0, 0, 0, 0, 0]
  );

  const warm = await sh(page, timed(legs), DEMO);
  const warmLaps = laps(warm.stderr);
  t.diagnostic(`warm: ${warm.ms} ms, legs ${JSON.stringify(warmLaps)}`);
  assert.match(warm.stdout.trim(), FINAL);

  await terminal(page);
  const cast = screencast(page);
  await run(page, `cd ${DEMO}`);
  const marker = `${bins[0]} -s`;
  await run(page, `time ${legs.join(' | ')}`);
  const shown = await finished(page, marker, 600000);
  const lines = shown
    .split(/\s{2,}|\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const final = lines.find((line) => FINAL.test(line)) ?? shown.match(/200 \d+ bytes/)?.[0];
  t.diagnostic(`terminal: ${final}; ${shown.match(/real\s+\d+m[\d.]+s/)?.[0]}`);
  assert.ok(final, shown);
  assert.equal(final, warm.stdout.trim());
  await new Promise((resolve) => setTimeout(resolve, 800));
  const shot = fileURLToPath(new URL(`pipeline-${bins.join('-')}.png`, page.dir));
  await page.screenshot(shot);
  const anim = await cast.stop(fileURLToPath(new URL(`pipeline-${bins.join('-')}`, page.dir)));
  t.diagnostic(
    `screenshot ${shot}${anim ? `; ${anim.frames} frames → ${anim.gif}, ${anim.mp4}` : ''}`
  );
  const report = {
    bins,
    cold: { ms: cold.ms, legs: coldLaps },
    warm: { ms: warm.ms, legs: warmLaps },
    final,
    shot,
    anim,
  };
  await mkdir(fileURLToPath(page.dir), { recursive: true });
  await writeFile(new URL('timings.json', page.dir), `${JSON.stringify(report, null, 2)}\n`);
  return report;
}

test('the pipeline shape, with the Linux curl in every leg', { skip: NEEDS_TARBALL }, async (t) => {
  await demo(t, ['curl-linux', 'curl-linux', 'curl-linux']);
});

test('the polyglot pipeline: Linux curl, Windows curl.exe, macOS curl', {
  skip: NEEDS_TARBALL || WAITING.windows || WAITING.darwin,
}, async (t) => {
  await demo(t, ['curl-linux', assets.windows.file, assets.darwin.file]);
});

test('Linux and Windows legs', {
  skip: NEEDS_TARBALL || WAITING.windows || (assets.darwin && 'covered by the full pipeline'),
}, async (t) => {
  await demo(t, ['curl-linux', assets.windows.file, 'curl-linux']);
});

test('Linux and Darwin legs', {
  skip: NEEDS_TARBALL || WAITING.darwin || (assets.windows && 'covered by the full pipeline'),
}, async (t) => {
  await demo(t, ['curl-linux', 'curl-linux', assets.darwin.file]);
});

test('Linux and win64 legs (box64 and Wine 10)', {
  skip:
    NEEDS_TARBALL ||
    (!WIN64 && 'set SLICC_POLYGLOT_WIN64=1 (about 148 MB more seeding)') ||
    WAITING.windows,
}, async (t) => {
  await demo(t, ['curl-linux', 'curl64.exe', 'curl-linux'], { warm64: true });
});
