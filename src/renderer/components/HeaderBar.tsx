import React from 'react';
import {
  Activity,
  Bot,
  CheckCircle2,
  Inbox,
  Maximize2,
  Megaphone,
  Minimize2,
  Palette,
  PanelRightClose,
  Plug,
  RefreshCw,
  Shield,
} from 'lucide-react';
import type { AppThemeId, BridgeStatus, GatewayConfig } from '../../shared/types';
import type { SidebarMode, TabId } from '../types';

interface HeaderBarProps {
  bridge: BridgeStatus;
  gateway: GatewayConfig;
  activeTab: TabId;
  pendingCount: number;
  activeCampaignCount: number;
  incomingCount: number;
  sidebarMode: SidebarMode;
  theme: AppThemeId;
  onSelectTab: (tab: TabId) => void;
  onCycleTheme: () => void;
  onReloadWhatsApp: () => void;
  onToggleWide: () => void;
  onCollapse: () => void;
}

const STATE_LABELS: Record<BridgeStatus['state'], string> = {
  initializing: 'Starting…',
  waiting_for_qr: 'Scan QR Code',
  connected: 'Connected',
  disconnected: 'Disconnected',
  demo_ready: 'Connected',
  error: 'Error',
};

export const HeaderBar: React.FC<HeaderBarProps> = ({
  bridge,
  gateway,
  activeTab,
  pendingCount,
  activeCampaignCount,
  incomingCount,
  sidebarMode,
  theme,
  onSelectTab,
  onCycleTheme,
  onReloadWhatsApp,
  onToggleWide,
  onCollapse,
}) => {
  const isPulse =
    bridge.state === 'connected' ||
    bridge.state === 'waiting_for_qr' ||
    bridge.state === 'initializing';

  const subtitle = (() => {
    if (bridge.state === 'connected') {
      const parts = [bridge.accountName, bridge.phoneNumber].filter(Boolean);
      return parts.length > 0 ? parts.join(' • ') : 'WhatsApp Web session active';
    }
    if (bridge.state === 'waiting_for_qr') {
      return 'Scan the QR code on the left with WhatsApp mobile';
    }
    if (bridge.lastError) {
      return bridge.lastError;
    }
    return bridge.waJsLoaded ? 'Bridge ready' : 'Loading WhatsApp Web…';
  })();

  return (
    <header className="header-bar">
      <div className="header-top">
        <div className="brand-group">
          <div className="brand-mark" title="WhatsAgent Control Center">
            <Bot size={17} strokeWidth={2.4} />
          </div>
          <div className="brand-meta">
            <div className="brand-title-row">
              <span className="brand-title">WhatsAgent</span>
              <span className={`status-pill ${bridge.state}`}>
                <span className={`status-dot ${isPulse ? 'pulse' : ''}`} />
                {STATE_LABELS[bridge.state]}
              </span>
            </div>
            <span className="brand-subtitle" title={subtitle}>
              {subtitle}
            </span>
          </div>
        </div>

        <div className="header-actions">
          <button
            className="icon-btn"
            onClick={onCycleTheme}
            title={`Switch color theme (current: ${theme})`}
            type="button"
          >
            <Palette size={14} />
          </button>
          <button
            className="icon-btn"
            onClick={onReloadWhatsApp}
            title="Reload WhatsApp Web"
            type="button"
          >
            <RefreshCw size={14} />
          </button>
          <button
            className="icon-btn"
            onClick={onToggleWide}
            title={sidebarMode === 'wide' ? 'Standard panel width (460px)' : 'Wide panel width (620px)'}
            type="button"
          >
            {sidebarMode === 'wide' ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>
          <button
            className="icon-btn"
            onClick={onCollapse}
            title="Collapse sidebar (Ctrl+B)"
            type="button"
          >
            <PanelRightClose size={15} />
          </button>
        </div>
      </div>

      <nav className="tab-bar" role="tablist">
        <button
          type="button"
          role="tab"
          title="Approvals (Ctrl+1)"
          aria-selected={activeTab === 'approvals'}
          className={`tab-btn ${activeTab === 'approvals' ? 'active' : ''}`}
          onClick={() => onSelectTab('approvals')}
        >
          <CheckCircle2 size={12.5} />
          <span>Approvals</span>
          {pendingCount > 0 && <span className="tab-badge">{pendingCount}</span>}
        </button>

        <button
          type="button"
          role="tab"
          title="Campaigns (Ctrl+2)"
          aria-selected={activeTab === 'campaigns'}
          className={`tab-btn ${activeTab === 'campaigns' ? 'active' : ''}`}
          onClick={() => onSelectTab('campaigns')}
        >
          <Megaphone size={12.5} />
          <span>Campaigns</span>
          {activeCampaignCount > 0 && (
            <span className="tab-badge neutral">{activeCampaignCount}</span>
          )}
        </button>

        <button
          type="button"
          role="tab"
          title="Inbox & Templates (Ctrl+3)"
          aria-selected={activeTab === 'inbox'}
          className={`tab-btn ${activeTab === 'inbox' ? 'active' : ''}`}
          onClick={() => onSelectTab('inbox')}
        >
          <Inbox size={12.5} />
          <span>Inbox</span>
          {incomingCount > 0 && <span className="tab-badge neutral">{incomingCount}</span>}
        </button>

        <button
          type="button"
          role="tab"
          title="Connect Agents & Webhooks (Ctrl+4)"
          aria-selected={activeTab === 'connect'}
          className={`tab-btn ${activeTab === 'connect' ? 'active' : ''}`}
          onClick={() => onSelectTab('connect')}
        >
          <Plug size={12.5} />
          <span>Connect</span>
          {gateway.running && <span className="tab-dot" />}
        </button>

        <button
          type="button"
          role="tab"
          title="Activity Log (Ctrl+5)"
          aria-selected={activeTab === 'activity'}
          className={`tab-btn ${activeTab === 'activity' ? 'active' : ''}`}
          onClick={() => onSelectTab('activity')}
        >
          <Activity size={12.5} />
          <span>Activity</span>
        </button>

        <button
          type="button"
          role="tab"
          title="Safety & Preferences (Ctrl+6)"
          aria-selected={activeTab === 'safety'}
          className={`tab-btn ${activeTab === 'safety' ? 'active' : ''}`}
          onClick={() => onSelectTab('safety')}
        >
          <Shield size={12.5} />
          <span>Safety</span>
        </button>
      </nav>
    </header>
  );
};
