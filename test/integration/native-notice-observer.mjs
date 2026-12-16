export function observeNavigationNotice() {
  const dock = document.querySelector('slicc-app')?.dock;
  const surface = () => {
    const roots = (dock?.api?.panels ?? [])
      .filter((panel) => panel.id.startsWith('chat:'))
      .map((panel) => dock.content(panel.id)?.shadowRoot?.querySelector('slicc-notices'))
      .filter((host) => host?.isConnected && host.checkVisibility());
    return roots.length === 1 ? roots[0].shadowRoot : null;
  };
  const root = surface();
  const selector = '[data-notice="guard-navigation"]';
  const meanings = new Map();
  for (const reason of [
    'failed-proof',
    'legacy-link',
    'protected',
    'callback',
    'unknown-destination',
  ]) {
    const advice =
      reason === 'legacy-link'
        ? ' Update the SLICC app, or use slicc CLI 1.94.0 or later, then reconnect and retry.'
        : '';
    meanings.set(`Seven’s guard blocked navigation to reading.test (${reason}).${advice}`, {
      status: 'confirmed',
      reason,
    });
    meanings.set(
      `Seven’s guard asked to block navigation to reading.test (${reason}), but the browser did not confirm it.${advice}`,
      { status: 'unconfirmed', reason }
    );
  }
  let active = false,
    ambiguous = false,
    unavailable = !root,
    match,
    finish;
  function sample() {
    if (!root || surface() !== root) {
      unavailable = true;
      return;
    }
    const cards = root.querySelectorAll(selector);
    if (!cards.length) return;
    if (!active || cards.length !== 1) {
      ambiguous = true;
      return;
    }
    const card = cards[0];
    if (!card.checkVisibility({ visibilityProperty: true, opacityProperty: true })) {
      ambiguous = true;
      return;
    }
    const next = meanings.get(card.querySelector('p')?.textContent);
    if (!next || (match && next !== match)) ambiguous = true;
    if (next) match = next;
  }
  const guardedSample = () => {
    try {
      sample();
    } catch {
      unavailable = true;
    }
  };
  const observer = new MutationObserver(() => {
    guardedSample();
    if (match || ambiguous || unavailable) finish?.();
  });
  if (root)
    observer.observe(root, {
      attributes: true,
      childList: true,
      characterData: true,
      subtree: true,
    });
  guardedSample();
  const close = () => observer.disconnect();
  return {
    begin() {
      guardedSample();
      active = true;
      return true;
    },
    result() {
      const verdict = () => {
        guardedSample();
        close();
        if (unavailable) return { status: 'unavailable' };
        if (ambiguous || !active) return { status: 'ambiguous' };
        return match ?? { status: 'not-observed' };
      };
      guardedSample();
      if (match || unavailable || ambiguous) return verdict();
      return new Promise((resolve) => {
        const deadline = setTimeout(() => finish(), 7500);
        finish = () => {
          clearTimeout(deadline);
          finish = undefined;
          resolve(verdict());
        };
      });
    },
    close,
  };
}
