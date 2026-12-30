export const SECOND_KERNEL = 'slicc-second-kernel';

export async function withSecondKernel(install, start) {
  const ended = Promise.withResolvers();
  let holding = null;
  const hold = () =>
    new Promise((granted, failed) => {
      navigator.locks
        .request(SECOND_KERNEL, { mode: 'shared' }, () => {
          granted();
          return ended.promise;
        })
        .catch(failed);
    });
  try {
    return await install(async () => {
      holding ??= hold();
      await holding;
      return start();
    });
  } finally {
    ended.resolve();
  }
}

export async function secondKernel() {
  const { held } = await navigator.locks.query();
  return held.some(({ name }) => name === SECOND_KERNEL);
}
