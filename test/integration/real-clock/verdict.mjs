import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { argv, exit } from 'node:process';

const [junit, name, out] = argv.slice(2);
const cases = JSON.parse(readFileSync(new URL('cases.json', import.meta.url), 'utf8'));
const selected = cases.find((entry) => entry.case === name);
if (!selected) throw new Error(`${name} is not a case in cases.json`);

const unescape = (text) =>
  text.replace(
    /&(lt|gt|quot|apos|amp);/g,
    (_, code) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' })[code]
  );
const attribute = (tag, key) => {
  const found = tag.match(new RegExp(`\\b${key}="([^"]*)"`));
  return found ? unescape(found[1]) : null;
};

let xml = '';
try {
  xml = readFileSync(junit, 'utf8');
} catch {}
const tests = [];
for (const [whole, open] of xml.matchAll(
  /(<testcase\b(?:\s+[\w:-]+="[^"]*")*)\s*(?:\/>|>[\s\S]*?<\/testcase>)/g
)) {
  if (basename(attribute(open, 'file') ?? '') !== basename(selected.file)) continue;
  const failure = whole.match(/<failure\b(?:\s+[\w:-]+="[^"]*")*/)?.[0];
  const skipped = /<skipped\b/.test(whole);
  const kind = failure
    ? ({ testTimeoutFailure: 'timeout', cancelledByParent: 'cancelled' }[
        attribute(failure, 'type')
      ] ?? 'assertion')
    : skipped
      ? 'skipped'
      : null;
  tests.push({ name: attribute(open, 'name'), status: kind ? 'failed' : 'passed', kind });
}
const passed = tests.filter((test) => test.status === 'passed').length;
const outcome =
  tests.length === 0
    ? 'missing'
    : passed === selected.tests && tests.length === selected.tests
      ? 'passed'
      : 'failed';
const result = { case: name, file: selected.file, expected: selected.tests, outcome, tests };
writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
console.log(JSON.stringify(result, null, 2));
if (outcome !== 'passed') {
  console.log(
    `::error::real clock / ${name}: expected ${selected.tests} passing tests in ${selected.file}, saw ${passed} of ${tests.length}`
  );
  exit(1);
}
