import {
  asideNotice,
  keepPrompt,
  keyOf,
  movable,
  putBackPrompt,
  sharedNotice,
} from './sudo-rules.js';

export const SHARED_NOTICE = 'guest-rules';
export const ASIDE_NOTICE = 'guest-rules-aside';

function teller(notices) {
  const told = new Map();
  let round = new Set();
  const forget = (id) => {
    told.delete(id);
    notices.remove(id);
  };
  return {
    tell(notice, rules, act) {
      round.add(notice.id);
      const about = JSON.stringify([notice.actions, rules.map(keyOf)]);
      const text = JSON.stringify(notice);
      const before = told.get(notice.id);
      if (before?.about === about && before.text === text) return;
      if (before?.about !== about) notices.remove(notice.id);
      told.set(notice.id, { about, text });
      notices.show(notice, act);
    },
    done() {
      for (const id of [...told.keys()]) if (!round.has(id)) forget(id);
      round = new Set();
    },
  };
}

export function createKeeper({ rules, notices, ask, again, nameOf }) {
  let kept = new Map();
  let loose = new Set();
  let shared = new Map();
  let active = null;
  const open = new Set();
  const { tell, done } = teller(notices);

  const keepable = (cone) => cone !== null && !loose.has(cone);
  const stays = (cone) => (rule) => !(keepable(cone) && kept.get(cone)?.includes(keyOf(rule)));
  const picked = (found, action) => found[Number(action.split(':')[1])];
  const activate = async (cone, rule, prompt) => {
    if (await ask(prompt(rule, nameOf(cone))))
      await again(() => kept.set(cone, [...(kept.get(cone) ?? []), keyOf(rule)]));
  };
  const back = (cone, found) => (action) =>
    action === 'show'
      ? again(() => open.delete(cone) || open.add(cone))
      : activate(cone, picked(found, action), putBackPrompt);
  const choose = (cone, found) => (action) =>
    action.startsWith('keep:')
      ? activate(cone, picked(found, action), keepPrompt)
      : again(() => rules.setAside([picked(found, action)]));

  async function guard(cone) {
    const names = cone && [cone];
    const found = await rules.list(names);
    await rules.setAside(found.filter(stays(cone)).filter(movable));
    const aside = await rules.aside(names);
    const known = [...found, ...aside].map(keyOf);
    if (kept.has(cone))
      kept.set(
        cone,
        kept.get(cone).filter((key) => known.includes(key))
      );
    return {
      shared: found.filter(stays(cone)).filter((rule) => !movable(rule)),
      aside: aside.filter(stays(cone)),
    };
  }

  const facts = (cone, elsewhere) => ({
    name: nameOf(cone),
    elsewhere,
    keepable: keepable(cone),
    open: !elsewhere && open.has(cone),
  });
  const sharedOf = (cone, found, elsewhere) =>
    sharedNotice(`${SHARED_NOTICE}:${cone}`, { ...facts(cone, elsewhere), rules: found });
  const asideOf = (cone, found, elsewhere) =>
    asideNotice(`${ASIDE_NOTICE}:${cone}`, { ...facts(cone, elsewhere), rules: found });

  function forget(guarded) {
    for (const cone of kept.keys()) if (!guarded.includes(cone)) kept.delete(cone);
    for (const cone of loose) if (!guarded.includes(cone)) loose.delete(cone);
    for (const cone of open) if (!guarded.includes(cone)) open.delete(cone);
  }

  return {
    load(record) {
      kept = new Map(Object.entries(record.kept ?? {}));
      loose = new Set(record.loose);
    },
    record: () => ({ kept: Object.fromEntries(kept), loose: [...loose] }),
    covers: (cone) => active === null || active.includes(cone),
    waits: (cone) => (shared.get(null) ?? shared.get(cone))?.length > 0,
    any: () => active === null || active.length > 0,
    unreviewed: (cone) => loose.add(cone),
    invite: (cone) => kept.delete(cone),
    elsewhere: (cone, { shared: open, aside }) => [
      ...(open.length ? [sharedOf(cone, open, true)] : []),
      ...(aside.length ? [asideOf(cone, aside, true)] : []),
    ],
    async reconcile(guarded) {
      const states = new Map();
      for (const cone of guarded ?? [null]) states.set(cone, await guard(cone));
      const staying = new Set([...states.values()].flatMap(({ aside }) => aside.map(keyOf)));
      await rules.putBack((await rules.allAside()).filter((rule) => !staying.has(keyOf(rule))));
      await rules.ask(guarded);
      active = guarded;
      if (guarded) forget(guarded);
      shared = new Map([...states].map(([cone, state]) => [cone, state.shared]));
      for (const [cone, state] of guarded ? states : []) {
        const { shared: undecided, aside } = state;
        if (undecided.length) tell(sharedOf(cone, undecided), undecided, choose(cone, undecided));
        if (aside.length) tell(asideOf(cone, aside), aside, back(cone, aside));
      }
      done();
      return states;
    },
  };
}
