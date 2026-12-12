import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {
  app,
  BaseWindow,
  nativeImage,
  screen,
  shell,
  WebContentsView,
  type WebContents,
} from 'electron';
import type { WhatsAppWebBridge, WindowBounds } from '../core';
import {
  applyWhatsAppUserAgent,
  configureWhatsAppSession,
  loadWaJsBundleSource,
  WHATSAPP_PARTITION,
  WHATSAPP_WEB_URL,
} from './wa-session';

export type SidebarMode = 'collapsed' | 'normal' | 'wide';

export const SIDEBAR_WIDTHS: Record<SidebarMode, number> = {
  collapsed: 56,
  normal: 460,
  wide: 620,
};

const DEFAULT_WINDOW_WIDTH = 1460;
const DEFAULT_WINDOW_HEIGHT = 900;
const MIN_WINDOW_WIDTH = 960;
const MIN_WINDOW_HEIGHT = 620;
const MIN_WHATSAPP_PANE_WIDTH = 420;
const MIN_SIDEBAR_WIDTH = 56;
const MAX_SIDEBAR_WIDTH = 720;
const BOUNDS_SAVE_DEBOUNCE_MS = 350;

export interface WindowManagerOptions {
  liveBridge: WhatsAppWebBridge;
  onWhatsAppReady?: () => void;
  getWindowBounds?: () => WindowBounds | undefined;
  setWindowBounds?: (bounds: WindowBounds) => void | Promise<unknown>;
  shouldMinimizeToTrayOnClose?: () => boolean;
  isQuitting?: () => boolean;
}

function isSafeExternalUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return (
      parsed.protocol === 'https:' ||
      parsed.protocol === 'http:' ||
      parsed.protocol === 'mailto:'
    );
  } catch {
    return false;
  }
}

function probeLocalUrl(url: string, timeoutMs = 300): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const req = http.get(url, { timeout: timeoutMs }, (res) => {
        res.resume();
        resolve(res.statusCode !== undefined && res.statusCode < 500);
      });
      req.on('timeout', () => {
        req.destroy();
        resolve(false);
      });
      req.on('error', () => resolve(false));
    } catch {
      resolve(false);
    }
  });
}

function loadAppWindowIcon(): Electron.NativeImage | undefined {
  const iconPath = path.resolve(__dirname, '../../build/icon.png');
  if (!fs.existsSync(iconPath)) return undefined;
  const img = nativeImage.createFromPath(iconPath);
  return img.isEmpty() ? undefined : img;
}

function inferSidebarMode(width: number): SidebarMode {
  if (width <= 100) return 'collapsed';
  if (width >= 540) return 'wide';
  return 'normal';
}

function resolveInitialBounds(saved?: WindowBounds): {
  x?: number;
  y?: number;
  width: number;
  height: number;
  sidebarMode: SidebarMode;
} {
  const width = Math.max(MIN_WINDOW_WIDTH, saved?.width ?? DEFAULT_WINDOW_WIDTH);
  const height = Math.max(MIN_WINDOW_HEIGHT, saved?.height ?? DEFAULT_WINDOW_HEIGHT);
  const sidebarMode: SidebarMode = saved?.sidebarMode ?? 'normal';

  if (typeof saved?.x === 'number' && typeof saved?.y === 'number') {
    const display = screen.getDisplayMatching({
      x: saved.x,
      y: saved.y,
      width,
      height,
    });
    const area = display.workArea;
    const isVisible =
      saved.x < area.x + area.width - 100 &&
      saved.x + width > area.x + 100 &&
      saved.y < area.y + area.height - 80 &&
      saved.y + height > area.y + 80;
    if (isVisible) {
      return { x: saved.x, y: saved.y, width, height, sidebarMode };
    }
  }

  return { width, height, sidebarMode };
}

export class WindowManager {
  private readonly liveBridge: WhatsAppWebBridge;
  private readonly onWhatsAppReady?: () => void;
  private readonly getWindowBounds?: () => WindowBounds | undefined;
  private readonly setWindowBounds?: (bounds: WindowBounds) => void | Promise<unknown>;
  private readonly shouldMinimizeToTrayOnClose?: () => boolean;
  private readonly isQuitting?: () => boolean;

  private mainWindow: BaseWindow | null = null;
  private whatsappView: WebContentsView | null = null;
  private panelView: WebContentsView | null = null;
  private sidebarWidth: number = SIDEBAR_WIDTHS.normal;
  private sidebarMode: SidebarMode = 'normal';
  private injectingWaJs = false;
  private saveBoundsTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: WindowManagerOptions) {
    this.liveBridge = options.liveBridge;
    this.onWhatsAppReady = options.onWhatsAppReady;
    this.getWindowBounds = options.getWindowBounds;
    this.setWindowBounds = options.setWindowBounds;
    this.shouldMinimizeToTrayOnClose = options.shouldMinimizeToTrayOnClose;
    this.isQuitting = options.isQuitting;
  }

  async createMainWindow(): Promise<BaseWindow> {
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      this.focusWindow();
      return this.mainWindow;
    }

    configureWhatsAppSession();

    const saved = this.getWindowBounds?.();
    const initial = resolveInitialBounds(saved);
    this.sidebarMode = initial.sidebarMode;
    this.sidebarWidth = SIDEBAR_WIDTHS[initial.sidebarMode];

    const icon = loadAppWindowIcon();

    const win = new BaseWindow({
      x: initial.x,
      y: initial.y,
      width: initial.width,
      height: initial.height,
      minWidth: MIN_WINDOW_WIDTH,
      minHeight: MIN_WINDOW_HEIGHT,
      title: 'WhatsAgent — AI-Ready WhatsApp Desktop',
      backgroundColor: '#0b141a',
      autoHideMenuBar: true,
      show: false,
      ...(icon ? { icon } : {}),
    });

    const whatsappView = new WebContentsView({
      webPreferences: {
        partition: WHATSAPP_PARTITION,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
        spellcheck: true,
      },
    });

    const preloadPath = path.join(__dirname, '../preload/panel-preload.js');
    const panelView = new WebContentsView({
      webPreferences: {
        preload: preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });

    whatsappView.setBackgroundColor('#0b141a');
    panelView.setBackgroundColor('#0b141a');

    win.contentView.addChildView(whatsappView);
    win.contentView.addChildView(panelView);

    this.mainWindow = win;
    this.whatsappView = whatsappView;
    this.panelView = panelView;

    this.configureWhatsAppView(whatsappView);
    this.configurePanelView(panelView);

    this.layoutViews();

    const relayoutAndPersist = () => {
      this.layoutViews();
      this.scheduleSaveBounds();
    };
    win.on('resize', relayoutAndPersist);
    win.on('move', () => this.scheduleSaveBounds());
    win.on('maximize', () => this.layoutViews());
    win.on('unmaximize', relayoutAndPersist);
    win.on('enter-full-screen', () => this.layoutViews());
    win.on('leave-full-screen', relayoutAndPersist);

    win.on('close', (event) => {
      if (this.isQuitting?.()) {
        return;
      }
      if (this.shouldMinimizeToTrayOnClose?.()) {
        event.preventDefault();
        win.hide();
      }
    });

    win.on('closed', () => {
      if (this.saveBoundsTimer) {
        clearTimeout(this.saveBoundsTimer);
        this.saveBoundsTimer = null;
      }
      this.liveBridge.attachExecutor(null);
      this.whatsappView = null;
      this.panelView = null;
      this.mainWindow = null;
    });

    win.show();

    await Promise.all([
      this.loadWhatsAppWeb(whatsappView),
      this.loadControlPanel(panelView),
    ]);

    return win;
  }

  private scheduleSaveBounds(): void {
    if (!this.setWindowBounds || !this.mainWindow || this.mainWindow.isDestroyed()) {
      return;
    }
    if (this.mainWindow.isMinimized() || this.mainWindow.isMaximized() || this.mainWindow.isFullScreen()) {
      return;
    }

    if (this.saveBoundsTimer) {
      clearTimeout(this.saveBoundsTimer);
    }

    this.saveBoundsTimer = setTimeout(() => {
      this.saveBoundsTimer = null;
      if (!this.mainWindow || this.mainWindow.isDestroyed()) return;
      if (this.mainWindow.isMinimized() || this.mainWindow.isMaximized() || this.mainWindow.isFullScreen()) {
        return;
      }
      const b = this.mainWindow.getBounds();
      void Promise.resolve(
        this.setWindowBounds?.({
          x: b.x,
          y: b.y,
          width: b.width,
          height: b.height,
          sidebarMode: this.sidebarMode,
        }),
      ).catch(() => {
        // Ignore non-fatal bounds save errors
      });
    }, BOUNDS_SAVE_DEBOUNCE_MS);
  }

  private configureWhatsAppView(view: WebContentsView): void {
    const wc = view.webContents;
    applyWhatsAppUserAgent(wc);

    this.liveBridge.attachExecutor({
      executeJavaScript: <T = unknown>(code: string) =>
        wc.executeJavaScript(code) as Promise<T>,
      isDestroyed: () => wc.isDestroyed(),
      getURL: () => wc.getURL(),
    });

    wc.setWindowOpenHandler(({ url }) => {
      if (isSafeExternalUrl(url)) {
        void shell.openExternal(url);
      }
      return { action: 'deny' };
    });

    wc.on('did-finish-load', () => {
      const currentUrl = wc.getURL();
      if (currentUrl.startsWith('https://web.whatsapp.com')) {
        void this.injectWaJsIntoView();
      }
    });

    wc.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
      if (errorCode === -3) return;
      console.warn(
        `[WhatsAgent] WhatsApp Web failed to load (${errorCode} ${errorDescription}): ${validatedURL}`,
      );
    });
  }

  private configurePanelView(view: WebContentsView): void {
    const wc = view.webContents;

    wc.setWindowOpenHandler(({ url }) => {
      if (isSafeExternalUrl(url)) {
        void shell.openExternal(url);
      }
      return { action: 'deny' };
    });

    if (process.env.WHATSAGENT_DEVTOOLS === '1') {
      wc.openDevTools({ mode: 'detach' });
    }
  }

  private async loadWhatsAppWeb(view: WebContentsView): Promise<void> {
    const userAgent = applyWhatsAppUserAgent(view.webContents);
    try {
      await view.webContents.loadURL(WHATSAPP_WEB_URL, { userAgent });
    } catch (err) {
      console.warn('[WhatsAgent] Initial WhatsApp Web load warning:', err);
    }
  }

  private async loadControlPanel(view: WebContentsView): Promise<void> {
    const explicitDevUrl = process.env.VITE_DEV_SERVER_URL?.trim();
    const defaultDevUrl = 'http://127.0.0.1:5173';
    const prodHtmlPath = path.resolve(__dirname, '../renderer/index.html');

    if (explicitDevUrl) {
      await view.webContents.loadURL(explicitDevUrl);
      return;
    }

    if (!app.isPackaged) {
      const devServerUp = await probeLocalUrl(defaultDevUrl);
      if (devServerUp) {
        await view.webContents.loadURL(defaultDevUrl);
        return;
      }
    }

    if (fs.existsSync(prodHtmlPath)) {
      await view.webContents.loadFile(prodHtmlPath);
      return;
    }

    await view.webContents.loadURL(defaultDevUrl);
  }

  private async injectWaJsIntoView(): Promise<void> {
    if (this.injectingWaJs) return;
    const waJsSource = loadWaJsBundleSource();
    if (!waJsSource) {
      console.warn('[WhatsAgent] WA-JS bundle source unavailable; skipping injection.');
      return;
    }

    this.injectingWaJs = true;
    try {
      const loaded = await this.liveBridge.injectWaJs(waJsSource);
      if (loaded) {
        this.onWhatsAppReady?.();
      }
    } catch (err) {
      console.warn('[WhatsAgent] WA-JS injection error:', err);
    } finally {
      this.injectingWaJs = false;
    }
  }

  layoutViews(): void {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) return;
    if (!this.whatsappView || !this.panelView) return;

    const { width, height } = this.mainWindow.getContentBounds();
    if (width <= 0 || height <= 0) return;

    const maxAllowedSidebar = Math.max(MIN_SIDEBAR_WIDTH, width - MIN_WHATSAPP_PANE_WIDTH);
    const effectiveSidebarWidth = Math.min(
      Math.max(this.sidebarWidth, MIN_SIDEBAR_WIDTH),
      maxAllowedSidebar,
    );
    const whatsappWidth = Math.max(0, width - effectiveSidebarWidth);

    this.whatsappView.setBounds({
      x: 0,
      y: 0,
      width: whatsappWidth,
      height,
    });

    this.panelView.setBounds({
      x: whatsappWidth,
      y: 0,
      width: effectiveSidebarWidth,
      height,
    });
  }

  setSidebarWidth(widthOrMode: number | SidebarMode): number {
    const requested =
      typeof widthOrMode === 'number'
        ? widthOrMode
        : SIDEBAR_WIDTHS[widthOrMode] ?? SIDEBAR_WIDTHS.normal;

    this.sidebarWidth = Math.min(
      MAX_SIDEBAR_WIDTH,
      Math.max(MIN_SIDEBAR_WIDTH, Math.round(requested)),
    );
    this.sidebarMode =
      typeof widthOrMode === 'number' ? inferSidebarMode(this.sidebarWidth) : widthOrMode;
    this.layoutViews();
    this.scheduleSaveBounds();
    return this.sidebarWidth;
  }

  reloadWhatsApp(): void {
    if (!this.whatsappView || this.whatsappView.webContents.isDestroyed()) return;
    const wc = this.whatsappView.webContents;
    const userAgent = applyWhatsAppUserAgent(wc);
    const currentUrl = wc.getURL();
    if (currentUrl && currentUrl.startsWith('https://web.whatsapp.com')) {
      wc.reloadIgnoringCache();
    } else {
      void wc.loadURL(WHATSAPP_WEB_URL, { userAgent });
    }
  }

  sendToPanel(channel: string, payload: unknown): void {
    const wc = this.panelView?.webContents;
    if (!wc || wc.isDestroyed()) return;
    wc.send(channel, payload);
  }

  getWindow(): BaseWindow | null {
    return this.mainWindow;
  }

  getPanelWebContents(): WebContents | null {
    return this.panelView?.webContents ?? null;
  }

  getWhatsAppWebContents(): WebContents | null {
    return this.whatsappView?.webContents ?? null;
  }

  focus(): void {
    this.focusWindow();
  }

  focusWindow(tab?: string): void {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) return;
    if (!this.mainWindow.isVisible()) {
      this.mainWindow.show();
    }
    if (this.mainWindow.isMinimized()) {
      this.mainWindow.restore();
    }
    this.mainWindow.focus();
    if (tab) {
      this.sendToPanel('whatsagent:focus-tab', tab);
    }
  }

  destroy(): void {
    if (this.saveBoundsTimer) {
      clearTimeout(this.saveBoundsTimer);
      this.saveBoundsTimer = null;
    }
    this.liveBridge.attachExecutor(null);
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      this.mainWindow.destroy();
    }
    this.whatsappView = null;
    this.panelView = null;
    this.mainWindow = null;
  }
}
