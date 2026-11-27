// Test-only stand-in for code that lives in tm.js: every function here appears in a stack trace under this file's
// name, which instrument tests use as the SDK marker (the real harness uses '/s/v1/tm.js').
/* eslint-disable @typescript-eslint/no-explicit-any */
export const SDK_MARKER = 'testing-fake-sdk';

export const sdkListen = (target: any, type: string, fn: any, opts?: any) => target.addEventListener(type, fn, opts);
export const sdkUnlisten = (target: any, type: string, fn: any, opts?: any) => target.removeEventListener(type, fn, opts);
export const sdkObserver = (Ctor: any, cb: any) => new Ctor(cb);
export const sdkRaf = (w: any, cb: any) => w.requestAnimationFrame(cb);
export const sdkTimeout = (w: any, cb: any, ms = 0, ...args: unknown[]) => w.setTimeout(cb, ms, ...args);
