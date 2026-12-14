import type { EdaHost } from './types';

let edaTestOverride: EdaHost | null = null;

/**
 * Returns the host JLCEDA Pro `eda` global object (or an injected mock during tests).
 * Never touches `window`, `document`, or `navigator` because all three are `undefined`
 * inside JLCEDA Pro's extension main sandbox.
 */
export function getEda(): EdaHost {
  if (edaTestOverride) {
    return edaTestOverride;
  }
  // Pro 4.1 can inject a lexical SDK binding without adding globalThis.eda.
  const candidate = typeof eda !== 'undefined'
    ? eda
    : (globalThis as Record<string, unknown>).eda as EdaHost | undefined;
  if (!candidate) {
    throw new Error('JLCEDA Pro runtime global `eda` is not available in this context.');
  }
  return candidate;
}

export function setEdaOverrideForTesting(mock: EdaHost | null): void {
  edaTestOverride = mock;
}

export function getEdaVersion(host: EdaHost): string {
  try {
    const version = host.sys_Environment?.getEditorCurrentVersion?.(true);
    if (typeof version === 'string' && version.trim()) {
      return version.trim();
    }
    const raw = host.sys_Environment?.getEditorCurrentVersion?.(false);
    if (typeof raw === 'string' && raw.trim()) {
      return raw.trim();
    }
  } catch {
    // Ignore version probe errors on older or restricted runtimes.
  }
  return 'unknown';
}

export function isExternalPermissionError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error ?? '');
  const lower = msg.toLowerCase();
  return (
    msg.includes('外部交互') ||
    msg.includes('权限') ||
    lower.includes('external interaction') ||
    lower.includes('permission') ||
    lower.includes('unauthorized') ||
    lower.includes('not allowed')
  );
}

export function formatError(error: unknown): string {
  if (error instanceof Error) {
    return error.message || error.name;
  }
  return String(error ?? 'Unknown error');
}

export function showToast(
  host: EdaHost,
  message: string,
  level: 'info' | 'success' | 'warn' | 'error' = 'info',
  timerSec = 4,
): void {
  try {
    if (host.sys_Message && typeof host.sys_Message.showToastMessage === 'function') {
      host.sys_Message.showToastMessage(
        message,
        level as ESYS_ToastMessageType,
        timerSec,
      );
      return;
    }
  } catch {
    // Fall back to deprecated sys_ToastMessage or log.
  }

  try {
    if (host.sys_ToastMessage && typeof host.sys_ToastMessage.showMessage === 'function') {
      host.sys_ToastMessage.showMessage(
        message,
        level as ESYS_ToastMessageType,
        timerSec,
      );
    }
  } catch {
    // Ignore toast UI failures in headless/test contexts.
  }
}

export function logDebug(host: EdaHost, message: string): void {
  try {
    if (host.sys_Log && typeof host.sys_Log.add === 'function') {
      host.sys_Log.add(`[CopyForAI] ${message}`, 'info' as any);
      return;
    }
  } catch {
    // Ignore log transport failures.
  }
}

export function milToMm(mil: number): number {
  return Math.round(mil * 0.0254 * 1000) / 1000;
}

export function roundNum(value: number, decimals = 2): number {
  const factor = Math.pow(10, decimals);
  return Math.round(value * factor) / factor;
}

export function safeCall<T>(fn: () => T, fallback: T): T {
  try {
    const result = fn();
    return result === undefined ? fallback : result;
  } catch {
    return fallback;
  }
}

export async function safeAsync<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
  try {
    const result = await fn();
    return result === undefined ? fallback : result;
  } catch {
    return fallback;
  }
}

const BASE64_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/**
 * Pure JS Uint8Array -> Base64 encoder (does not depend on `window.btoa` or `Buffer`).
 */
export function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < len;
    const has2 = i + 2 < len;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;

    const triplet = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64_ALPHABET[(triplet >>> 18) & 0x3f];
    out += BASE64_ALPHABET[(triplet >>> 12) & 0x3f];
    out += has1 ? BASE64_ALPHABET[(triplet >>> 6) & 0x3f] : '=';
    out += has2 ? BASE64_ALPHABET[triplet & 0x3f] : '=';
  }
  return out;
}

export async function blobToBase64(blob: Blob | Uint8Array | undefined): Promise<string | undefined> {
  if (!blob) {
    return undefined;
  }
  if (blob instanceof Uint8Array) {
    return bytesToBase64(blob);
  }
  if (typeof (blob as Blob).arrayBuffer === 'function') {
    const ab = await (blob as Blob).arrayBuffer();
    return bytesToBase64(new Uint8Array(ab));
  }
  return undefined;
}

/**
 * Pure JS UTF-8 encoder (works even if TextEncoder is absent in stripped sandboxes).
 */
export function utf8ToBytes(str: string): Uint8Array {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(str);
  }
  const out: number[] = [];
  for (let i = 0; i < str.length; i += 1) {
    let code = str.charCodeAt(i);
    if (code < 0x80) {
      out.push(code);
    } else if (code < 0x800) {
      out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
        i += 1;
        out.push(
          0xf0 | (code >> 18),
          0x80 | ((code >> 12) & 0x3f),
          0x80 | ((code >> 6) & 0x3f),
          0x80 | (code & 0x3f),
        );
      }
    } else {
      out.push(
        0xe0 | (code >> 12),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return new Uint8Array(out);
}
