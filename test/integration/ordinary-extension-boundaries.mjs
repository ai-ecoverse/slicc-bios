export async function observeOrdinaryPage(destination) {
  const client = await globalThis.sliccKernelClient();
  const extension = globalThis.sliccExtension.cdp;
  const seen = {
    start: false,
    documentPause: false,
    commit: false,
    load: false,
    pausePairs: 'unseen',
  };
  let firstPause;
  const committed = new Set();
  const off = extension.on(({ method, params, sessionId }) => {
    if (method === 'Page.frameStartedNavigating' && params?.url === destination) seen.start = true;
    if (
      method === 'Fetch.requestPaused' &&
      params?.resourceType === 'Document' &&
      params.request?.url === destination &&
      params.responseStatusCode === undefined &&
      params.responseErrorReason === undefined
    ) {
      seen.documentPause = true;
      const request = params.requestId;
      if (typeof sessionId !== 'string' || !sessionId || typeof request !== 'string' || !request) {
        seen.pausePairs = 'unknown';
      } else if (seen.pausePairs === 'unseen') {
        firstPause = { sessionId, request };
        seen.pausePairs = 'one';
      } else if (seen.pausePairs === 'one') {
        const sameRequest = request === firstPause.request;
        seen.pausePairs =
          sessionId === firstPause.sessionId
            ? sameRequest
              ? 'same-pair'
              : 'different-request'
            : sameRequest
              ? 'different-session'
              : 'different-session-and-request';
      } else if (seen.pausePairs !== 'unknown') seen.pausePairs = 'multiple';
    }
    if (method === 'Page.frameNavigated' && params?.frame && !params.frame.parentId) {
      if (params.frame.url === destination) {
        seen.commit = true;
        if (typeof sessionId === 'string') committed.add(sessionId);
      } else committed.delete(sessionId);
    }
    if (method === 'Page.loadEventFired' && committed.has(sessionId)) seen.load = true;
  });
  let fragment = '';
  let atResult;
  try {
    const { status, stdout, stderr } = await client.run(
      ['/tmp/ordinary-navigation.wasm', destination],
      {
        cwd: '/tmp',
        onStdout(text) {
          const parts = (fragment + text).split('\n');
          fragment = parts.pop();
          if (!atResult && parts.some((line) => line.startsWith('navigation-result '))) {
            atResult = { ...seen };
            globalThis.reportGuestResult('true');
          }
        },
      }
    );
    const lines = stdout.trim().split('\n');
    return {
      status,
      started: lines.includes('navigation-start'),
      atResult,
      afterExit: { ...seen },
      continuation:
        lines.find((line) =>
          /^continue-phase reply=(success|error|unseen|unknown) laterPause=(helper-document|fixture-owner|unknown|unseen|multiple)$/.test(
            line
          )
        ) ?? 'no receipt',
      rejectionWording:
        lines.find((line) =>
          /^continue-error class=(request-not-seen|out-of-reach|check-held-back|unguarded-tab|unanswered-page|session-no-record|surface-protected|navigation-unsettled|frames-unanswered|relay-disconnected|target-detached|session-detached|unknown)$/.test(
            line
          )
        ) ?? 'no receipt',
      wire:
        lines.find((line) =>
          /^wire-phase reply=(success|error|unsuccessful-result|not-seen|ambiguous) documentEnabled=(true|false) commit=(true|false) load=(true|false) pause=(helper-document|fixture-owner|unknown|multiple|not-seen) continueWrite=(sent|unknown|not-seen) helperCommit=(true|false)$/.test(
            line
          )
        ) ?? 'no receipt',
      receipt:
        lines.find((line) =>
          /^navigation-result sent=(true|false) returned=(true|false) reply=(true|false) load=(true|false)$/.test(
            line
          )
        ) ?? 'no receipt',
      failure: /^navigation-failed [a-z-]+$/.test(stderr.trim()) ? stderr.trim() : undefined,
    };
  } finally {
    off();
    await client.close();
  }
}
