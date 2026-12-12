import fs from 'node:fs';
import path from 'node:path';
import { Menu, nativeImage, Tray, type MenuItemConstructorOptions } from 'electron';
import type { AppSnapshot } from '../shared/types';

export interface TrayManagerOptions {
  onShowWindow: (tab?: string) => void;
  onPauseAllCampaigns: () => Promise<void>;
  onQuit: () => void;
}

function loadTrayIcon(): Electron.NativeImage {
  const candidates = [
    path.resolve(__dirname, '../../build/tray-icon.png'),
    path.resolve(__dirname, '../../build/icon.png'),
  ];

  for (const iconPath of candidates) {
    if (fs.existsSync(iconPath)) {
      const img = nativeImage.createFromPath(iconPath);
      if (!img.isEmpty()) {
        return process.platform === 'darwin'
          ? img.resize({ width: 18, height: 18 })
          : img.resize({ width: 24, height: 24 });
      }
    }
  }

  return nativeImage.createEmpty();
}

export class TrayManager {
  private readonly options: TrayManagerOptions;
  private tray: Tray | null = null;
  private lastSnapshot: AppSnapshot | null = null;

  constructor(options: TrayManagerOptions) {
    this.options = options;
  }

  create(): void {
    if (this.tray && !this.tray.isDestroyed()) return;

    const icon = loadTrayIcon();
    const tray = new Tray(icon);
    tray.setToolTip('WhatsAgent — Starting…');

    tray.on('click', () => {
      this.options.onShowWindow();
    });

    tray.on('double-click', () => {
      this.options.onShowWindow();
    });

    this.tray = tray;
    this.update(this.lastSnapshot);
  }

  update(snapshot: AppSnapshot | null): void {
    this.lastSnapshot = snapshot;
    if (!this.tray || this.tray.isDestroyed()) return;

    const pendingCount =
      snapshot?.approvals.filter((item) => item.status === 'pending').length ?? 0;
    const runningCampaigns =
      snapshot?.campaigns.filter((c) => c.status === 'running').length ?? 0;

    const modeLabel =
      snapshot?.bridge.mode === 'demo'
        ? 'Demo Sandbox'
        : snapshot?.bridge.state === 'connected'
          ? 'WhatsApp Connected'
          : snapshot?.bridge.state === 'waiting_for_qr'
            ? 'Waiting for QR'
            : 'WhatsApp Live';

    const pendingSummary =
      pendingCount === 1
        ? '1 pending approval'
        : `${pendingCount} pending approvals`;

    const tooltip =
      pendingCount > 0
        ? `WhatsAgent — ${pendingSummary} (${modeLabel})`
        : `WhatsAgent — ${modeLabel}`;

    this.tray.setToolTip(tooltip);

    const template: MenuItemConstructorOptions[] = [
      {
        label: `WhatsAgent (${modeLabel})`,
        enabled: false,
      },
      {
        label:
          pendingCount > 0
            ? `Pending Approvals: ${pendingCount}`
            : 'No pending approvals',
        enabled: false,
      },
      { type: 'separator' },
      {
        label: 'Show WhatsAgent',
        click: () => this.options.onShowWindow(),
      },
      {
        label:
          pendingCount > 0
            ? `Open Approvals (${pendingCount})`
            : 'Open Approvals',
        click: () => this.options.onShowWindow('approvals'),
      },
      {
        label:
          runningCampaigns > 0
            ? `Pause All Running Campaigns (${runningCampaigns})`
            : 'Pause All Running Campaigns',
        enabled: runningCampaigns > 0,
        click: () => {
          void this.options.onPauseAllCampaigns();
        },
      },
      { type: 'separator' },
      {
        label: 'Quit WhatsAgent',
        click: () => this.options.onQuit(),
      },
    ];

    this.tray.setContextMenu(Menu.buildFromTemplate(template));
  }

  destroy(): void {
    if (this.tray && !this.tray.isDestroyed()) {
      this.tray.destroy();
    }
    this.tray = null;
  }
}
