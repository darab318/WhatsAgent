import fs from 'node:fs';
import { session, type Session, type WebContents } from 'electron';

export const WHATSAPP_PARTITION = 'persist:whatsapp';
export const WHATSAPP_WEB_URL = 'https://web.whatsapp.com';

let cachedWaJsSource: string | null | undefined;
let configuredSession = false;

/**
 * Builds a clean modern Chrome desktop User-Agent matching the bundled Chromium
 * version while stripping Electron / app tokens so WhatsApp Web does not reject
 * the browser as unsupported.
 */
export function buildChromeDesktopUserAgent(): string {
  const chromeVersion = process.versions.chrome || '134.0.6998.165';

  switch (process.platform) {
    case 'darwin':
      return `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVersion} Safari/537.36`;
    case 'linux':
      return `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVersion} Safari/537.36`;
    case 'win32':
    default:
      return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVersion} Safari/537.36`;
  }
}

/**
 * Applies the clean Chrome desktop User-Agent to a WebContents instance.
 */
export function applyWhatsAppUserAgent(webContents: WebContents): string {
  const userAgent = buildChromeDesktopUserAgent();
  webContents.setUserAgent(userAgent);
  return userAgent;
}

/**
 * Narrowly relaxes only script-src in WhatsApp Web's CSP header so injected
 * @wppconnect/wa-js evaluates cleanly without weakening unrelated directives.
 */
function adjustCspHeader(headerValue: string): string {
  const directives = headerValue
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean);

  const updated = directives.map((directive) => {
    if (!/^script-src\b/i.test(directive)) {
      return directive;
    }
    let next = directive;
    if (!next.includes("'unsafe-inline'")) {
      next += " 'unsafe-inline'";
    }
    if (!next.includes("'unsafe-eval'")) {
      next += " 'unsafe-eval'";
    }
    return next;
  });

  return updated.join('; ');
}

/**
 * Configures the persistent WhatsApp Electron session (`persist:whatsapp`):
 * - Sets a clean Chrome desktop User-Agent at both session and request header levels.
 * - Strips any Electron brand tokens from Sec-Ch-Ua headers if present.
 * - Narrowly adjusts CSP script-src on https://web.whatsapp.com/* so WA-JS runs reliably.
 */
export function configureWhatsAppSession(): Session {
  const waSession = session.fromPartition(WHATSAPP_PARTITION);
  const userAgent = buildChromeDesktopUserAgent();
  waSession.setUserAgent(userAgent);

  if (configuredSession) {
    return waSession;
  }
  configuredSession = true;

  waSession.webRequest.onBeforeSendHeaders(
    { urls: ['https://*.whatsapp.com/*', 'https://*.whatsapp.net/*'] },
    (details, callback) => {
      const headers = { ...details.requestHeaders };

      // Ensure User-Agent header has no Electron tokens
      for (const key of Object.keys(headers)) {
        if (key.toLowerCase() === 'user-agent') {
          delete headers[key];
        }
        if (key.toLowerCase() === 'sec-ch-ua' && typeof headers[key] === 'string') {
          headers[key] = headers[key].replace(/Electron/gi, 'Google Chrome');
        }
      }
      headers['User-Agent'] = userAgent;

      callback({ requestHeaders: headers });
    },
  );

  waSession.webRequest.onHeadersReceived(
    { urls: ['https://web.whatsapp.com/*'] },
    (details, callback) => {
      if (!details.responseHeaders) {
        callback({});
        return;
      }

      const responseHeaders: Record<string, string[]> = { ...details.responseHeaders };
      for (const key of Object.keys(responseHeaders)) {
        if (key.toLowerCase() === 'content-security-policy') {
          const values = responseHeaders[key];
          if (Array.isArray(values)) {
            responseHeaders[key] = values.map(adjustCspHeader);
          }
        }
      }

      callback({ responseHeaders });
    },
  );

  // Grant standard permissions WhatsApp Web needs (notifications, media) gracefully
  waSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    const allowed = new Set(['notifications', 'media', 'clipboard-read', 'clipboard-sanitized-write']);
    callback(allowed.has(permission));
  });

  return waSession;
}

/**
 * Resolves the bundled `@wppconnect/wa-js` browser script on disk.
 * Modern `@wppconnect/wa-js` exports `"."` -> `"./dist/wppconnect-wa.js"` in its
 * package.json `"exports"` map, so resolving the package root works cleanly under
 * strict Node.js export resolution while falling back to the legacy subpath.
 */
export function resolveWaJsBundlePath(): string {
  try {
    return require.resolve('@wppconnect/wa-js');
  } catch {
    return require.resolve('@wppconnect/wa-js/dist/wppconnect-wa.js');
  }
}

/**
 * Resolves and reads the `@wppconnect/wa-js` bundle from disk.
 * Returns null if the package bundle cannot be found.
 */
export function loadWaJsBundleSource(): string | null {
  if (cachedWaJsSource !== undefined) {
    return cachedWaJsSource;
  }

  try {
    const resolvedPath = resolveWaJsBundlePath();
    const source = fs.readFileSync(resolvedPath, 'utf8');
    cachedWaJsSource = source;
    return source;
  } catch (err) {
    console.warn('[WhatsAgent] Could not load @wppconnect/wa-js bundle:', err);
    cachedWaJsSource = null;
    return null;
  }
}
