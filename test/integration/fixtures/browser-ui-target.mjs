export async function browserUiTarget(send, { timeoutMs = 5000, intervalMs = 100 } = {}) {
  const listed = async () => {
    const { targetInfos } = await send('Target.getTargets', {});
    return targetInfos.find((info) => info.type === 'browser_ui');
  };
  let ui = await listed();
  if (ui) return ui;
  let refusal;
  try {
    await send('Browser.executeBrowserCommand', { commandId: 'openTabSearch' });
  } catch (error) {
    refusal = error;
  }
  const deadline = Date.now() + timeoutMs;
  while (!(ui = await listed()) && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  if (!ui)
    throw new Error(
      `no browser_ui target, even after openTabSearch ${refusal ? `failed: ${refusal.message}` : 'answered'}`
    );
  return ui;
}
