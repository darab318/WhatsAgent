import fs from 'node:fs';
import path from 'node:path';
import { app, nativeImage, Notification } from 'electron';
import type { BridgeMode, RealtimeEvent } from '../shared/types';
import {
  AppStore,
  DemoWhatsAppBridge,
  WhatsAgentService,
  WhatsAppWebBridge,
} from '../core';
import { GatewayServer } from '../gateway';
import { registerIpcHandlers } from './ipc';
import { TrayManager } from './tray';
import { WindowManager } from './window-manager';

const DEFAULT_GATEWAY_HOST = '127.0.0.1';
const DEFAULT_GATEWAY_PORT = 47821;
const STATUS_POLL_INTERVAL_MS = 4000;
const NOTIFICATION_COOLDOWN_MS = 2500;

function parseGatewayPort(rawPort: string | undefined): number {
  if (!rawPort) return DEFAULT_GATEWAY_PORT;
  const parsed = Number.parseInt(rawPort, 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    return DEFAULT_GATEWAY_PORT;
  }
  return parsed;
}

function loadNotificationIcon(): Electron.NativeImage | undefined {
  const iconPath = path.resolve(__dirname, '../../build/icon.png');
  if (!fs.existsSync(iconPath)) return undefined;
  const img = nativeImage.createFromPath(iconPath);
  return img.isEmpty() ? undefined : img;
}

let store: AppStore | null = null;
let service: WhatsAgentService | null = null;
let gatewayServer: GatewayServer | null = null;
let windowManager: WindowManager | null = null;
let trayManager: TrayManager | null = null;
let disposeIpc: (() => void) | null = null;
let unsubTraySnapshot: (() => void) | null = null;
let unsubRealtime: (() => void) | null = null;
let statusPollTimer: ReturnType<typeof setInterval> | null = null;
let lastPushedBridgeKey = '';
let lastNotificationAt = 0;
let isQuitting = false;
let isShuttingDown = false;

async function pushLatestSnapshotIfChanged(force = false): Promise<void> {
  if (!service || !windowManager) return;
  try {
    const snapshot = await service.getSnapshot();
    const bridgeKey = `${snapshot.bridge.mode}:${snapshot.bridge.state}:${snapshot.bridge.waJsLoaded}:${snapshot.bridge.accountName ?? ''}:${snapshot.bridge.phoneNumber ?? ''}:${snapshot.bridge.lastError ?? ''}`;
    if (force || bridgeKey !== lastPushedBridgeKey) {
      lastPushedBridgeKey = bridgeKey;
      windowManager.sendToPanel('whatsagent:snapshot', snapshot);
      trayManager?.update(snapshot);
    }
  } catch (err) {
    console.warn('[WhatsAgent] Status refresh error:', err);
  }
}

function handleRealtimeNotification(event: RealtimeEvent): void {
  if (!service || event.type !== 'approval.created') return;
  if (!service.getSettings().desktopNotifications) return;
  if (!Notification.isSupported()) return;

  // Coalesce burst notifications (e.g. bulk campaigns queuing multiple approvals at once)
  const now = Date.now();
  if (now - lastNotificationAt < NOTIFICATION_COOLDOWN_MS) return;
  lastNotificationAt = now;

  const payload = event.payload ?? {};
  const recipientName =
    typeof payload.recipientName === 'string' && payload.recipientName.trim()
      ? payload.recipientName.trim()
      : 'WhatsApp Contact';
  const agentName =
    typeof payload.agentName === 'string' && payload.agentName.trim()
      ? payload.agentName.trim()
      : 'AI Agent';
  const rawMessage = typeof payload.message === 'string' ? payload.message.trim() : '';
  const preview =
    rawMessage.length > 90 ? `${rawMessage.slice(0, 87)}…` : rawMessage || 'Message ready for review';

  const icon = loadNotificationIcon();
  const notification = new Notification({
    title: `Approval needed — ${recipientName}`,
    body: `${agentName}: ${preview}`,
    ...(icon ? { icon } : {}),
  });

  notification.on('click', () => {
    if (windowManager) {
      if (!windowManager.getWindow()) {
        void windowManager.createMainWindow().then(() => {
          windowManager?.focusWindow('approvals');
        });
      } else {
        windowManager.focusWindow('approvals');
      }
    }
  });

  notification.show();
}

async function bootstrap(): Promise<void> {
  const dataDir = app.getPath('userData');
  const host = DEFAULT_GATEWAY_HOST;
  const port = parseGatewayPort(process.env.WHATSAGENT_PORT);
  const initialMode: BridgeMode = 'whatsapp-web';

  store = new AppStore(dataDir);
  const apiKey = store.getApiKey();

  const liveBridge = new WhatsAppWebBridge();
  const demoBridge = new DemoWhatsAppBridge();

  service = new WhatsAgentService({
    store,
    liveBridge,
    demoBridge,
    initialMode,
    initialGatewayConfig: {
      host,
      port,
      apiKey,
      running: false,
      baseUrl: `http://${host}:${port}`,
      mcpUrl: `http://${host}:${port}/mcp`,
      openApiUrl: `http://${host}:${port}/openapi.json`,
    },
  });

  gatewayServer = new GatewayServer({
    service,
    host,
    port,
    apiKey,
  });

  try {
    const startedConfig = await gatewayServer.start();
    console.log(`[WhatsAgent] Local Agent Gateway listening on ${startedConfig.baseUrl}`);
  } catch (err) {
    console.error('[WhatsAgent] Failed to start GatewayServer:', err);
  }

  windowManager = new WindowManager({
    liveBridge,
    onWhatsAppReady: () => {
      void pushLatestSnapshotIfChanged(true);
    },
    getWindowBounds: () => store?.getWindowBounds(),
    setWindowBounds: (bounds) => store?.setWindowBounds(bounds),
    shouldMinimizeToTrayOnClose: () => Boolean(service?.getSettings().minimizeToTrayOnClose),
    isQuitting: () => isQuitting || isShuttingDown,
  });

  const projectRoot = path.resolve(__dirname, '../..');
  disposeIpc = registerIpcHandlers({
    service,
    windowManager,
    projectRoot,
  });

  trayManager = new TrayManager({
    onShowWindow: (tab) => {
      if (!windowManager) return;
      if (!windowManager.getWindow()) {
        void windowManager.createMainWindow().then(() => {
          if (tab) windowManager?.focusWindow(tab);
        });
      } else {
        windowManager.focusWindow(tab);
      }
    },
    onPauseAllCampaigns: async () => {
      if (!service) return;
      const running = service.listCampaigns().filter((c) => c.status === 'running');
      for (const campaign of running) {
        try {
          await service.pauseCampaign(campaign.id);
        } catch (err) {
          console.warn(`[WhatsAgent] Failed to pause campaign ${campaign.id}:`, err);
        }
      }
    },
    onQuit: () => {
      isQuitting = true;
      app.quit();
    },
  });
  trayManager.create();

  unsubTraySnapshot = service.onChange((snapshot) => {
    trayManager?.update(snapshot);
  });

  unsubRealtime = service.onRealtimeEvent((event) => {
    handleRealtimeNotification(event);
  });

  await windowManager.createMainWindow();

  // Seed initial tray menu & tooltip with live snapshot
  try {
    const initialSnapshot = await service.getSnapshot();
    trayManager.update(initialSnapshot);
  } catch {
    // Non-fatal initial tray update
  }

  // Periodically check WhatsApp Web authentication/connection changes so the
  // header status pill & tray update automatically after QR scan or reconnect.
  statusPollTimer = setInterval(() => {
    if (!service || service.getBridgeMode() !== 'whatsapp-web') return;
    void pushLatestSnapshotIfChanged(false);
  }, STATUS_POLL_INTERVAL_MS);
}

async function shutdown(): Promise<void> {
  if (isShuttingDown) return;
  isShuttingDown = true;
  isQuitting = true;

  if (statusPollTimer) {
    clearInterval(statusPollTimer);
    statusPollTimer = null;
  }

  if (unsubTraySnapshot) {
    unsubTraySnapshot();
    unsubTraySnapshot = null;
  }

  if (unsubRealtime) {
    unsubRealtime();
    unsubRealtime = null;
  }

  if (disposeIpc) {
    disposeIpc();
    disposeIpc = null;
  }

  if (trayManager) {
    trayManager.destroy();
    trayManager = null;
  }

  if (gatewayServer) {
    try {
      await gatewayServer.stop();
    } catch (err) {
      console.warn('[WhatsAgent] Error stopping GatewayServer:', err);
    }
    gatewayServer = null;
  }

  if (service) {
    try {
      service.dispose();
    } catch (err) {
      console.warn('[WhatsAgent] Error disposing WhatsAgentService:', err);
    }
    service = null;
  }

  if (store) {
    try {
      await store.flush();
    } catch (err) {
      console.warn('[WhatsAgent] Error flushing AppStore:', err);
    }
    store = null;
  }
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();

if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    windowManager?.focusWindow();
  });

  app.whenReady().then(() => {
    void bootstrap().catch((err) => {
      console.error('[WhatsAgent] Fatal startup error:', err);
    });
  });

  app.on('activate', () => {
    if (windowManager && !windowManager.getWindow()) {
      void windowManager.createMainWindow();
    } else {
      windowManager?.focusWindow();
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  app.on('before-quit', (event) => {
    isQuitting = true;
    if (isShuttingDown) return;
    event.preventDefault();
    void shutdown().finally(() => {
      app.quit();
    });
  });
}
