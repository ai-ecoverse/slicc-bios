export const KERNEL_WORKER_POLICY =
  "script-src 'self' 'unsafe-eval' blob: data:; connect-src 'self' blob: data:; font-src 'none'";
export const STRICT_WORKER_POLICY =
  "default-src 'none'; script-src 'unsafe-eval' blob: data:; worker-src blob:; connect-src blob: data:";
export const STRICT = '?policy=strict';
