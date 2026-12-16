import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export function ordinaryDecision(destination) {
  let navigationGuard, owner, entry, registration, sid, rid, id, identity, finished;
  let ambiguousNavigation = false;
  let ambiguous = false;
  let sent = false;
  let adapterReply = 'unseen';
  let gate = 'unclassified';
  let offerAtEntry = 'unknown';
  let fixturePositiveWrite = 'unseen';
  let openerLookup = 'unobserved';
  let requestAtEntry = 'unknown';
  let quarantineAtEntry = false,
    quarantinedWhilePending = false;
  const classification = (guard) => {
    const marked = guard.requests.get(rid);
    return marked === true ? 'protected' : marked === false ? 'ordinary' : 'unknown';
  };
  const matches = (guard, object) => guard === owner && identity?.has(object);
  const response = (m) => {
    if (m.error && !m.result)
      return m.error.code === -32000 &&
        m.error.message ===
          'slicc: refused: seven’s own pages and the vault are out of reach of browser automation'
        ? 'out-of-reach'
        : 'other-error';
    return m.result && !m.error ? 'success' : 'unknown';
  };
  return {
    publish(guard, m, caller) {
      if (ambiguousNavigation || guard !== navigationGuard) return;
      if (m.method === 'Fetch.requestPaused') {
        const p = m.params;
        if (
          p?.resourceType !== 'Document' ||
          p.request?.url !== destination ||
          p.responseStatusCode !== undefined ||
          p.responseErrorReason !== undefined
        )
          return;
        const e = guard.sessions.get(m.sessionId);
        if (
          !e?.documentPattern?.accepted ||
          !e.documentPattern.catchAll ||
          guard.privateSessions.has(m.sessionId)
        )
          return;
        if (
          owner ||
          typeof m.sessionId !== 'string' ||
          !m.sessionId ||
          typeof p.requestId !== 'string' ||
          !p.requestId
        ) {
          ambiguous = true;
          return;
        }
        owner = guard;
        entry = e;
        registration = e.documentPattern;
        sid = m.sessionId;
        rid = p.requestId;
      } else if (matches(guard, caller) && m.id === id && m.sessionId === sid) {
        if (finished) {
          ambiguous = true;
          return;
        }
        finished = {
          phase: !sent
            ? 'before-caller-forward'
            : adapterReply === 'unseen'
              ? 'adapter-call-no-reply'
              : 'after-adapter-reply',
          adapterReply,
          gate,
          offerAtEntry,
          requestAtEntry,
          requestAtReply: classification(guard),
          fixturePositiveWrite,
          openerLookup,
          sameEntryAtReply: guard.sessions.get(sid) === entry,
          sameRegistrationAtReply: guard.sessions.get(sid)?.documentPattern === registration,
          blockedAtReply: guard.blocked.has(sid),
          quarantineAtEntry,
          quarantinedWhilePending,
          quarantineAtReply: guard.quarantined.has(sid),
          markedUnsafeAtReply: guard.unsafe.has(caller),
          outward: response(m),
        };
      }
    },
    caller(guard, m) {
      if (ambiguousNavigation) return;
      if (
        guard.route === 'extension' &&
        m.method === 'Page.navigate' &&
        m.params?.url === destination
      ) {
        if (
          navigationGuard ||
          !Number.isSafeInteger(m.id) ||
          typeof m.sessionId !== 'string' ||
          !m.sessionId
        )
          ambiguousNavigation = true;
        else navigationGuard = guard;
        return;
      }
      if (guard !== owner || m.sessionId !== sid) return;
      if (identity && m.id === id) {
        ambiguous = true;
        return;
      }
      if (m.method !== 'Fetch.continueRequest' || m.params?.requestId !== rid) return;
      if (identity || !Number.isSafeInteger(m.id) || Object.keys(m.params).length !== 1) {
        ambiguous = true;
        return;
      }
      id = m.id;
      identity = new WeakSet([m, m.params]);
      offerAtEntry =
        guard.sessions.get(sid) !== entry
          ? 'entry-changed'
          : entry.documentPattern !== registration
            ? 'registration-changed'
            : entry.offered?.has(rid)
              ? 'offered'
              : 'not-offered';
      requestAtEntry = classification(guard);
      quarantineAtEntry = guard.quarantined.has(sid);
    },
    lookup(guard, m, answer, timedOut) {
      if (!matches(guard, m)) return;
      openerLookup =
        answer === undefined
          ? 'no-answer-at-bound'
          : timedOut
            ? 'call-timeout'
            : answer.error
              ? 'error'
              : 'result';
    },
    positive(guard, m, key) {
      if (guard !== owner || finished || key !== rid || m.params?.request?.url !== destination)
        return;
      const writer = !m.sessionId
        ? 'unknown'
        : m.sessionId === sid
          ? 'same-session'
          : 'different-session';
      fixturePositiveWrite =
        fixturePositiveWrite === 'unseen' || fixturePositiveWrite === writer ? writer : 'mixed';
    },
    quarantine(guard, m) {
      if (!finished && matches(guard, m)) quarantinedWhilePending = true;
    },
    send(guard, m, outgoing) {
      if (guard !== owner || !identity || m.id !== id || m.sessionId !== sid) return;
      if (sent || !matches(guard, m) || outgoing !== m) {
        ambiguous = true;
        return;
      }
      sent = true;
    },
    receive(guard, m) {
      if (!sent || guard !== owner || m.id !== id || m.sessionId !== sid) return;
      if (adapterReply !== 'unseen') {
        ambiguous = true;
        return;
      }
      if (
        !finished &&
        (guard.internal.has(id) || !matches(guard, guard.asked.get(JSON.stringify([sid, id]))))
      ) {
        ambiguous = true;
        return;
      }
      adapterReply = response(m);
    },
    mark(guard, object, why, original) {
      if (matches(guard, object) && gate === 'unclassified') gate = why;
      return original;
    },
    read(expectedDestination) {
      if (expectedDestination !== destination) return { calibration: 'different-fixture' };
      if (ambiguousNavigation) return { calibration: 'ambiguous-navigation' };
      if (!navigationGuard) return { calibration: 'module-only' };
      const calibration = 'fixture-navigation-at-guard';
      if (ambiguous) return { calibration, phase: 'ambiguous' };
      if (finished) return { calibration, ...finished };
      if (identity)
        return {
          calibration,
          phase: 'no-correlated-output',
          enteredAdapterSend: sent,
          adapterReply,
          gate,
          offerAtEntry,
          requestAtEntry,
        };
      return { calibration, phase: owner ? 'no-matched-command' : 'no-matched-offer' };
    },
  };
}

export async function ordinaryGuardBuild(destination) {
  assert.match(destination, /^http:\/\/navigation\.test:\d+\/ordinary\.html$/);
  let source = await readFile(new URL('../../src/seed/guard.js', import.meta.url), 'utf8');
  assert.equal(
    createHash('sha256').update(source).digest('hex'),
    'ed529e262336517e27dafc346624add60ca986a6107593a70779c0e1bbbdbb47'
  );
  const replace = (needle, result) => {
    assert.equal(
      source.split(needle).length,
      2,
      'ordinary phase marker must identify one original site'
    );
    source = source.replace(needle, () => result);
  };
  const before = (needle, statement) => replace(needle, `${statement}\n${needle}`);
  const mark = (line, value, object, label) =>
    replace(line, line.replace(value, `decision.mark(this, ${object}, ${label}, ${value})`));
  before(
    'this.guarded.onmessage?.(JSON.stringify(message));',
    'decision.publish(this, message, caller);'
  );
  before(
    'if (this.callerIds.has(key)) return this.refuse(message, FAILED, false);',
    'decision.caller(this, message);'
  );
  before(
    'this.connection.send(JSON.stringify(outgoing));',
    'decision.send(this, message, outgoing);'
  );
  replace(
    'if (command.sessionId !== sessionId || RECOVERS.has(command.method)) continue;\n      this.unsafe.add(command);',
    'if (command.sessionId !== sessionId || RECOVERS.has(command.method)) continue;\n      decision.quarantine(this, command);\n      this.unsafe.add(command);'
  );
  before('this.notePlacement(message, stamp);', 'decision.receive(this, message);');
  replace('async openerInfo(targetId) {', 'async openerInfo(targetId, probeCommand = undefined) {');
  replace(
    'const info = await this.reuse(`opener:${targetId}`, this.arrivals.get(message), () =>\n        this.openerInfo(targetId)',
    'const info = await this.reuse(`opener:${targetId}`, this.arrivals.get(message), () =>\n        this.openerInfo(targetId, message)'
  );
  before(
    'const info = answer?.result?.targetInfo;\n    return !answer?.error',
    'decision.lookup(this, probeCommand, answer, TIMEOUTS.has(answer));'
  );
  before(
    'const waiting = this.settle(requestId, marked);',
    'if (marked) decision.positive(this, message, requestId);'
  );
  before(
    'this.remember(params.requestId, true);',
    'decision.positive(this, message, params.requestId);\n    if (params.networkId !== params.requestId) decision.positive(this, message, params.networkId);'
  );
  mark(
    "if (info?.type !== 'page' || (await this.surfaceOpener(info))) return PROTECTED;",
    'PROTECTED',
    'message',
    "!info ? 'opener-info-unavailable' : info.type !== 'page' ? 'opener-not-page' : 'opener-refused'"
  );
  before(
    'this.cut(message.sessionId);\n      return PROTECTED;',
    "decision.mark(this, message, 'frame-refused');"
  );
  mark(
    'if (!(await this.admitContent(message)) || (await this.recover(message))) return PROTECTED;',
    'PROTECTED',
    'message',
    "'precheck-admission'"
  );
  mark(
    'if (this.plainly(method, params, sessionId)) return PROTECTED;',
    'PROTECTED',
    'params',
    "this.blocked.has(sessionId) || !this.shown.has(sessionId) ? 'hidden-session' : 'plain-policy'"
  );
  mark('if (this.requests.get(id)) return PROTECTED;', 'PROTECTED', 'params', "'request-marked'");
  replace(
    'if (unguarded) return unguarded;\n    if ((method',
    "if (unguarded) return decision.mark(this, message, 'navigation-arm-refused', unguarded);\n    if ((method"
  );
  before(
    'const target = this.sessions.get(message.sessionId)?.targetId;\n    this.rateLimitedWarn(\n      `pass',
    "decision.mark(this, message, ['admitContent', 'departing', 'blocked', 'gone', 'locked'].includes(reason) ? 'pass-' + reason : 'pass-unknown');"
  );
  replace(
    'if (!(await this.admitAnswer(was))) return this.refuse(was);',
    "if (!(await this.admitAnswer(was))) return this.refuse(decision.mark(this, was, 'reply-admission', was));"
  );
  replace(
    'if (this.blankSealed(was)) return this.refuse(was);',
    "if (this.blankSealed(was)) return this.refuse(decision.mark(this, was, 'reply-sealed', was));"
  );
  const pending = source.slice(
    source.indexOf('  refusePending(sessionId) {'),
    source.indexOf('  cut(sessionId, parent,')
  );
  assert.equal(pending.split('else this.refuse(command);').length, 3);
  replace(
    pending,
    pending.replaceAll(
      'else this.refuse(command);',
      "else this.refuse(decision.mark(this, command, 'pending-cut', command));"
    )
  );
  replace(
    'if (why) return this.refuse(message, why);',
    "if (why) return this.refuse(decision.mark(this, message, 'send-check-other', message), why);"
  );
  before(
    'this.refuse(was);\n    return true;\n  }\n\n  unsafeContent',
    "decision.mark(this, was, 'reply-session-blocked');"
  );
  before(
    'this.refuse(command);\n    }\n  }\n\n  quarantine',
    "decision.mark(this, command, 'pending-detach');"
  );
  before(
    'this.refuse(message);\n    return true;\n  }\n\n  start(watchPlacement)',
    "decision.mark(this, message, 'unsafe-command');"
  );
  return `${source}\nconst decision = (${ordinaryDecision})(${JSON.stringify(destination)});\nexport const ordinaryGuardReceipt = decision.read;\n`;
}
