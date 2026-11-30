// Shared by the sign-in, sign-up and password forms (design.md section 4).

/** Core refuses shorter passwords (VALIDATION_FAILED); the forms say so before sending. */
export const MIN_PASSWORD_LENGTH = 10;

/** A loose check: the server is the judge, this only catches a missing "@" before a round trip. */
export const looksLikeEmail = (value: string): boolean =>
  /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value.trim());

/** What the device list shows ("Windows, Chrome"). Kept short: core accepts 60 characters. */
export function deviceLabel(): string {
  if (typeof navigator === 'undefined') return 'Web browser';
  const ua = navigator.userAgent;
  const os = /Android/i.test(ua)
    ? 'Android'
    : /iPhone|iPad/i.test(ua)
      ? 'iOS'
      : /Windows/i.test(ua)
        ? 'Windows'
        : /Mac/i.test(ua)
          ? 'Mac'
          : /Linux/i.test(ua)
            ? 'Linux'
            : 'Device';
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /Chrome\//.test(ua)
      ? 'Chrome'
      : /Firefox\//.test(ua)
        ? 'Firefox'
        : /Safari\//.test(ua)
          ? 'Safari'
          : 'browser';
  return `${os}, ${browser}`.slice(0, 60);
}
