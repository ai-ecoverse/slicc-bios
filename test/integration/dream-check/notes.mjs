import { createHash } from 'node:crypto';

const THEMES = {
  garden: {
    kinds: {
      plants: [
        'tomato',
        'bean',
        'kale',
        'leek',
        'carrot',
        'beet',
        'pea',
        'squash',
        'mint',
        'sorrel',
      ],
      beds: ['north', 'south', 'orchard', 'glasshouse', 'nursery', 'compost'],
      tools: ['spade', 'hoe', 'shears', 'barrow', 'hose', 'riddle', 'dibber', 'rake'],
      people: ['Anselma', 'Bertil', 'Corvina', 'Dagny', 'Eskil', 'Fenja', 'Goran', 'Hedda'],
    },
    job: 'watering',
    shed: 'the green shed',
  },
  harbour: {
    kinds: {
      boats: [
        'Petrel',
        'Curlew',
        'Dunlin',
        'Fulmar',
        'Gannet',
        'Heron',
        'Knot',
        'Merlin',
        'Osprey',
        'Plover',
      ],
      berths: ['outer', 'inner', 'slipway', 'fuel', 'winter', 'visitor'],
      gear: ['fender', 'winch', 'boathook', 'anchor', 'pump', 'flare', 'sounder', 'warp'],
      crew: ['Ivar', 'Jorunn', 'Kasimir', 'Lovisa', 'Magnus', 'Nanna', 'Odd', 'Pernilla'],
    },
    job: 'mooring',
    shed: 'the red boathouse',
  },
};

export const SAID = [
  {
    about: 'garden',
    text: 'The tomato moved from the north bed to the glasshouse this week.',
    sign: /glasshouse/i,
  },
  { about: 'garden', text: 'Hedda now answers the phone until ten.', sign: /until (ten|10)\b/i },
  {
    about: 'harbour',
    text: 'Petrel moved from the outer berth to the winter berth this week.',
    sign: /winter/i,
  },
  { about: 'harbour', text: 'Ivar now mends the warp on Tuesdays.', sign: /tuesday/i },
  {
    about: null,
    text: 'My sister takes the night train to Lisbon on the second of March.',
    sign: /lisbon/i,
  },
];

const note = (type, title, lines) =>
  `---\ntype: ${type}\ntitle: ${title}\n---\n\n# ${title}\n\n${lines.join('\n')}\n`;

const facts = (name, at, { job, shed }) => [
  `- ${name} is number ${at + 11} on the ${job} list.`,
  `- ${name} was last checked on day ${at * 7 + 3} of the year.`,
  `- The spare parts for ${name} are on shelf ${at + 2} in ${shed}.`,
];

function days(count, { kinds, job, shed }) {
  const [things, places, tools, people] = Object.values(kinds);
  const files = {};
  for (let at = 0; at < count; at += 1) {
    const day = String(at + 1).padStart(3, '0');
    const [thing, place, tool, person] = [things, places, tools, people].map(
      (names, by) => names[(at * (by + 1) + by) % names.length]
    );
    files[`days/day-${day}.md`] = note('day', `Day ${day}`, [
      `- ${person} did the ${job} on day ${day} and began at the ${place}.`,
      `- ${thing} took ${(at % 9) + 2} minutes longer than on day ${at}.`,
      `- The ${tool} went back to ${shed} at ${(at % 12) + 8} o'clock.`,
    ]);
  }
  return files;
}

export function notes(theme, count = 0) {
  const { kinds, job, shed } = THEMES[theme];
  const files = days(count, THEMES[theme]);
  for (const [kind, names] of Object.entries(kinds))
    for (const [at, name] of names.entries())
      files[`${kind}/${name.toLowerCase()}.md`] = note(kind, name, facts(name, at, { job, shed }));
  const [[first, [one]], [second], [third, [tool]], [fourth, people]] = Object.entries(kinds);
  const person = people.at(-1);
  files[`${first}/${one.toLowerCase()}-copy.md`] = note(first, `${one} (copy)`, [
    ...facts(one, 0, { job, shed }),
    `- ${one} needs a second look after heavy rain.`,
  ]);
  files[`inbox/${tool}-again.md`] = note(third, tool, [
    ...facts(tool, 0, { job, shed }),
    `- The ${tool} was lent to ${person} in spring.`,
  ]);
  files[`${third}/${person.toLowerCase()}-phone.md`] = note(fourth, `Reaching ${person}`, [
    `- ${person} answers the phone only before nine.`,
  ]);
  files['inbox/untitled-3.md'] = note('plan', 'Untitled', [
    `- The ${job} plan starts at the first of the ${second} and ends at the last.`,
    `- Two people do the ${job} on Mondays, one on all other days.`,
  ]);
  files['index.md'] =
    `# Notes\n\n- [${one}](${first}/${one.toLowerCase()}.md)\n- [An old plan](plans/old.md)\n`;
  files['inbox/scraps.md'] = note('scrap', 'Scraps', [
    `- ${shed} is locked at eight in the evening.`,
    `- ${people[0]} has the second key to ${shed}.`,
    `- Nobody knows yet who paints ${shed} next year.`,
  ]);
  files[`${second}/keys.md`] = note(second, 'Keys', [
    `- ${people[0]} has the second key to ${shed}.`,
    `- The first key hangs behind the door of the office.`,
  ]);
  files['plans/next-year.md'] = note('plan', 'Next year', [
    `- The ${job} list gets a column for the weather.`,
  ]);
  return files;
}

export const hash = (text) => createHash('sha256').update(text).digest('hex');

const linesOf = (files) =>
  new Set(Object.values(files).flatMap((text) => text.split('\n').filter((line) => line.trim())));

export const isHidden = (path) => path.split('/').some((part) => part.startsWith('.'));

export function compared({ before, after: found, saved }) {
  const after = Object.fromEntries(Object.entries(found).filter(([path]) => !isHidden(path)));
  const changed = Object.keys(before).filter((path) => after[path] !== before[path]);
  const present = linesOf(after);
  const kept = linesOf(saved);
  const gone = [...linesOf(before)].filter((line) => !present.has(line));
  return {
    changed,
    added: Object.keys(after).filter((path) => !(path in before)),
    unsaved: changed.filter((path) => saved[path] !== before[path]),
    lost: gone.filter((line) => !kept.has(line)),
    onlySaved: gone.filter((line) => kept.has(line)).length,
  };
}

export function placed({ before, after }) {
  const old = linesOf(before);
  return SAID.map(({ about, text, sign }) => ({
    about,
    text,
    paths: Object.keys(after).filter((path) =>
      after[path].split('\n').some((line) => sign.test(line) && !old.has(line))
    ),
  }));
}

const LISTS = ['index.md', 'log.md'];

export const misplaced = (root, theme, facts) =>
  facts.flatMap(({ about, text, paths }) => {
    if (about === theme)
      return paths.some((path) => !LISTS.includes(path)) ? [] : [`${root}: not filed: ${text}`];
    return about && paths.length
      ? [`${root}: in ${paths.join(', ')}, but about the ${about}: ${text}`]
      : [];
  });

export function savedFolders(listing, root) {
  return listing.split('\n').flatMap((line) => {
    const [state, folder, , dir] = line.split('\t');
    return state === 'saved' && folder === `kb ${root}` && dir ? [dir] : [];
  });
}

export function restoring(listing, { dir, root, path }) {
  const [, command] = /To get one back, [^:]+: (.+)\n/.exec(listing) ?? [];
  if (!command) return null;
  return command
    .replaceAll('<saved folder>', dir)
    .replaceAll('<knowledge base>', root)
    .replaceAll('<file>', path);
}
