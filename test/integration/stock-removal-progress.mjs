export class RemovalDeadline extends Error {}

export function removalProgress(clientTimeout = () => false) {
  const state = {
    stage: 'bridge setup',
    firstFailure: null,
    physicalRemoval: false,
    detachObserved: null,
    detachAtPostCall: null,
    listedAtPostCall: null,
    listedAtExit: null,
    postApi: 'not called',
  };
  const kind = (error) =>
    error instanceof RemovalDeadline
      ? 'fixture deadline'
      : clientTimeout(error)
        ? 'client timeout'
        : 'error';
  const fail = (error) => {
    state.firstFailure ??= { stage: state.stage, kind: kind(error) };
  };
  async function at(stage, work) {
    if (!state.firstFailure) state.stage = stage;
    try {
      return await work();
    } catch (error) {
      fail(error);
      throw error;
    }
  }
  function report(pub, incomplete = false) {
    const post = pub.after;
    const known =
      pub.confirmed && !incomplete && !pub.postGap && !pub.otherPost && !post?.duplicate;
    let outcome = 'unknown';
    if (state.postApi === 'not called') outcome = 'not reached';
    else if (state.postApi === 'fixture deadline' || state.postApi === 'client timeout')
      outcome = state.postApi;
    else if (state.postApi === 'returned') {
      if (post?.match)
        outcome = known
          ? 'returned matching PNG'
          : 'returned matching public PNG; observation incomplete';
      else if (pub.returnedPostPng === true) outcome = 'returned PNG without a matched reply';
      else if (pub.returnedPostPng === false) outcome = 'returned non-PNG';
    } else if (state.postApi === 'client rejected' && known) {
      if (!post) outcome = 'client failed before a matching public capture request was observed';
      else if (post.reply === 'standard refusal' && post.refused)
        outcome = 'standard capture refusal and client rejection';
      else if (post.reply === 'standard refusal')
        outcome = 'client rejection not matched to public refusal';
      else if (post.reply) outcome = 'other capture error';
    }
    return {
      ...state,
      postApiCalled: state.postApi !== 'not called',
      postCaptureOutcome: outcome,
      matchingPublicCapture: post?.duplicate
        ? 'ambiguous'
        : post
          ? 'observed'
          : state.postApi === 'not called'
            ? 'not attempted'
            : known
              ? 'not observed'
              : 'unmeasured',
      returnedPostPng: pub.returnedPostPng ?? null,
      matchedPostPng: !!post?.match,
    };
  }
  return { state, at, fail, kind, report };
}
