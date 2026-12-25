const FULL =
  'This browser’s storage is full, so SLICC can’t start. Your files are still here. Make room outside SLICC, for example by deleting files on this device, then reload.';

export function fullStorage(error) {
  return error?.code === 'ENOSPC' || error?.name === 'QuotaExceededError' ? FULL : null;
}
