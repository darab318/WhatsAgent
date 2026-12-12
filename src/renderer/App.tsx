import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Bot,
  CheckCircle2,
  Inbox,
  Megaphone,
  PanelRightOpen,
  Plug,
  Shield,
  X,
} from 'lucide-react';
import type {
  AgentInstallResult,
  AgentIntegrationId,
  AgentIntegrationStatus,
  AgentRestartResult,
  AppSnapshot,
  AppThemeId,
  BridgeMode,
  MessageAttachment,
} from '../shared/types';

const THEME_CYCLE: AppThemeId[] = ['emerald', 'violet', 'ocean', 'coral', 'amber', 'light'];
import type {
  CreateAgentProfileInput,
  CreateCampaignInput,
  CreateTemplateInput,
  CreateWebhookInput,
  SimulateIncomingInput,
  UpdateAgentProfileInput,
  UpdateSafetySettingsInput,
} from '../shared/schemas';
import type { AgentConfigBundle } from '../shared/service-interface';
import { TAB_ORDER, type SidebarMode, type TabId } from './types';
import { HeaderBar } from './components/HeaderBar';
import { ApprovalsTab } from './components/ApprovalsTab';
import { CampaignsTab } from './components/CampaignsTab';
import { TemplatesAndInboxTab } from './components/TemplatesAndInboxTab';
import { AgentConnectTab } from './components/AgentConnectTab';
import { ActivityTab } from './components/ActivityTab';
import { SettingsTab } from './components/SettingsTab';

interface ToastState {
  id: number;
  kind: 'success' | 'error' | 'info';
  message: string;
}

const STATUS_DOT_COLOR: Record<AppSnapshot['bridge']['state'], string> = {
  connected: '#06cf9c',
  demo_ready: '#53bdeb',
  waiting_for_qr: '#f59e0b',
  initializing: '#f59e0b',
  disconnected: '#f15c6d',
  error: '#f15c6d',
};

const QUICK_DEMO_REPLIES: SimulateIncomingInput[] = [
  {
    sender: '+447700900111',
    body: 'Thanks! Leo is excited for Saturday — confirmed UK 2 skates and we will be at the gate by 9:10 AM.',
  },
  {
    sender: '+447700900222',
    body: 'Hi! Quick question — should Maya bring a packed lunch or is hot chocolate included at the rink?',
  },
  {
    sender: '+447700900333',
    body: 'All set for Aarav! Let us know if you need another parent chaperone for the coach ride.',
  },
];

function isValidTabId(value: string): value is TabId {
  return (TAB_ORDER as string[]).includes(value);
}

export const App: React.FC = () => {
  const api = window.whatsagent;

  const [snapshot, setSnapshot] = useState<AppSnapshot | null>(null);
  const [configs, setConfigs] = useState<AgentConfigBundle | null>(null);
  const [integrations, setIntegrations] = useState<AgentIntegrationStatus[]>([]);
  const [activeTab, setActiveTab] = useState<TabId>('approvals');
  const [sidebarMode, setSidebarMode] = useState<SidebarMode>('normal');
  const [lastExpandedMode, setLastExpandedMode] = useState<'normal' | 'wide'>('normal');

  const [busyIds, setBusyIds] = useState<Set<string>>(new Set());
  const [busyBulk, setBusyBulk] = useState(false);
  const [busyModeSwitch, setBusyModeSwitch] = useState(false);
  const [busySavingSettings, setBusySavingSettings] = useState(false);
  const [busyDemo, setBusyDemo] = useState(false);
  const [busySimulate, setBusySimulate] = useState(false);
  const demoReplyCursor = useRef(0);

  const [toast, setToast] = useState<ToastState | null>(null);
  const toastTimer = useRef<number | null>(null);

  const showToast = useCallback((kind: ToastState['kind'], message: string) => {
    if (toastTimer.current) {
      window.clearTimeout(toastTimer.current);
    }
    setToast({ id: Date.now(), kind, message });
    toastTimer.current = window.setTimeout(() => {
      setToast(null);
    }, 3400);
  }, []);

  const refreshSnapshot = useCallback(async () => {
    if (!api) return;
    try {
      const next = await api.getSnapshot();
      setSnapshot(next);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to load state');
    }
  }, [api, showToast]);

  const refreshConfigs = useCallback(async () => {
    if (!api) return;
    try {
      const next = await api.getAgentConfigs();
      setConfigs(next);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to load agent configs');
    }
  }, [api, showToast]);

  const updateSidebar = useCallback(
    async (mode: SidebarMode) => {
      setSidebarMode(mode);
      if (mode !== 'collapsed') {
        setLastExpandedMode(mode);
      }
      if (!api) return;
      try {
        await api.setSidebarWidth(mode);
      } catch (err) {
        showToast('error', err instanceof Error ? err.message : 'Resize failed');
      }
    },
    [api, showToast],
  );

  useEffect(() => {
    if (!api) return;
    void refreshSnapshot();
    void refreshConfigs();

    const unsubSnapshot = api.onSnapshot((next) => {
      setSnapshot(next);
    });

    const unsubFocus = api.onFocusTab((tab) => {
      if (isValidTabId(tab)) {
        setActiveTab(tab);
        setSidebarMode((current) => {
          if (current === 'collapsed') {
            void api.setSidebarWidth(lastExpandedMode);
            return lastExpandedMode;
          }
          return current;
        });
      }
    });

    return () => {
      unsubSnapshot();
      unsubFocus();
      if (toastTimer.current) window.clearTimeout(toastTimer.current);
    };
  }, [api, refreshSnapshot, refreshConfigs, lastExpandedMode]);

  // Global keyboard shortcuts: Ctrl+1..Ctrl+6 tabs, Ctrl+B collapse/expand, Escape toast
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && !e.altKey && !e.shiftKey) {
        if (e.key >= '1' && e.key <= '6') {
          const idx = Number(e.key) - 1;
          const targetTab = TAB_ORDER[idx];
          if (targetTab) {
            e.preventDefault();
            setActiveTab(targetTab);
            if (sidebarMode === 'collapsed') {
              void updateSidebar(lastExpandedMode);
            }
          }
          return;
        }
        if (e.key.toLowerCase() === 'b') {
          e.preventDefault();
          void updateSidebar(sidebarMode === 'collapsed' ? lastExpandedMode : 'collapsed');
          return;
        }
      }
      if (e.key === 'Escape' && toast) {
        setToast(null);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [sidebarMode, lastExpandedMode, updateSidebar, toast]);

  const refreshIntegrations = useCallback(async () => {
    if (!api) return;
    try {
      const list = await api.getAgentIntegrations();
      setIntegrations(list);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to check installed AI apps');
    }
  }, [api, showToast]);

  const activeTheme: AppThemeId = snapshot?.settings?.theme ?? 'emerald';

  useEffect(() => {
    if (activeTheme === 'emerald') {
      delete document.documentElement.dataset.theme;
    } else {
      document.documentElement.dataset.theme = activeTheme;
    }
  }, [activeTheme]);

  const handleCycleTheme = useCallback(async () => {
    if (!api) return;
    const idx = THEME_CYCLE.indexOf(activeTheme);
    const next = THEME_CYCLE[(idx + 1) % THEME_CYCLE.length];
    try {
      await api.updateSettings({ theme: next });
      showToast('info', `Theme switched to ${next.charAt(0).toUpperCase() + next.slice(1)}`);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to switch theme');
    }
  }, [api, activeTheme, showToast]);

  const handleInstallIntegration = useCallback(
    async (
      id: AgentIntegrationId,
      customConfigPath?: string,
    ): Promise<AgentInstallResult | null> => {
      if (!api) return null;
      try {
        const result = await api.installAgentIntegration(id, customConfigPath);
        await refreshIntegrations();
        await refreshSnapshot();
        showToast('success', result.message);
        return result;
      } catch (err) {
        showToast('error', err instanceof Error ? err.message : 'Could not connect app');
        return null;
      }
    },
    [api, refreshIntegrations, refreshSnapshot, showToast],
  );

  const handleBrowseAndInstallIntegration = useCallback(
    async (id: AgentIntegrationId): Promise<AgentInstallResult | null> => {
      if (!api) return null;
      try {
        const picked = await api.pickAgentConfigPath(id);
        if (!picked) return null;
        return await handleInstallIntegration(id, picked);
      } catch (err) {
        showToast('error', err instanceof Error ? err.message : 'Could not select config file');
        return null;
      }
    },
    [api, handleInstallIntegration, showToast],
  );

  const handleUninstallIntegration = useCallback(
    async (id: AgentIntegrationId): Promise<void> => {
      if (!api) return;
      try {
        const result = await api.uninstallAgentIntegration(id);
        await refreshIntegrations();
        showToast('info', result.message);
      } catch (err) {
        showToast('error', err instanceof Error ? err.message : 'Could not disconnect app');
      }
    },
    [api, refreshIntegrations, showToast],
  );

  const handleRestartClaude = useCallback(async (): Promise<AgentRestartResult | null> => {
    if (!api) return null;
    try {
      const result = await api.restartClaudeDesktop();
      showToast(result.restarted ? 'success' : 'info', result.message);
      return result;
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Could not restart Claude');
      return null;
    }
  }, [api, showToast]);

  const withBusyId = useCallback(async (id: string, fn: () => Promise<void>) => {
    setBusyIds((prev) => new Set(prev).add(id));
    try {
      await fn();
    } finally {
      setBusyIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  }, []);

  const handleSetBridgeMode = async (mode: BridgeMode) => {
    if (!api || !snapshot || snapshot.bridge.mode === mode) return;
    setBusyModeSwitch(true);
    try {
      await api.setBridgeMode(mode);
      await refreshSnapshot();
      showToast(
        'info',
        mode === 'demo'
          ? 'Switched to Demo Sandbox mode'
          : 'Switched to live WhatsApp Web mode',
      );
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to switch mode');
    } finally {
      setBusyModeSwitch(false);
    }
  };

  const handleReloadWhatsApp = async () => {
    if (!api) return;
    try {
      await api.reloadWhatsApp();
      showToast('info', 'Reloading WhatsApp Web…');
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to reload');
    }
  };

  const handleApprove = async (id: string) => {
    if (!api) return;
    await withBusyId(id, async () => {
      try {
        const updated = await api.approveItem(id);
        showToast(
          'success',
          updated.status === 'scheduled'
            ? 'Message approved and scheduled'
            : 'Message approved and sent',
        );
      } catch (err) {
        showToast('error', err instanceof Error ? err.message : 'Failed to send message');
      }
    });
  };

  const handleReject = async (id: string) => {
    if (!api) return;
    await withBusyId(id, async () => {
      try {
        await api.rejectItem(id, 'Rejected in Control Center');
        showToast('info', 'Message rejected');
      } catch (err) {
        showToast('error', err instanceof Error ? err.message : 'Failed to reject');
      }
    });
  };

  const handleEdit = async (id: string, message: string, scheduledFor?: string | null) => {
    if (!api) return;
    await withBusyId(id, async () => {
      try {
        await api.editApproval(id, message, scheduledFor);
        showToast('success', 'Message draft updated');
      } catch (err) {
        showToast('error', err instanceof Error ? err.message : 'Failed to update draft');
      }
    });
  };

  const handleApproveAll = async () => {
    if (!api) return;
    setBusyBulk(true);
    try {
      const processed = await api.approveAllPending();
      showToast('success', `Processed ${processed.length} pending item(s)`);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to approve all');
    } finally {
      setBusyBulk(false);
    }
  };

  const handleOpenChat = async (chatId: string) => {
    if (!api) return;
    try {
      await api.openChat(chatId);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Could not open chat');
    }
  };

  const handleApproveCampaign = async (id: string) => {
    if (!api) return;
    await withBusyId(id, async () => {
      try {
        const updated = await api.approveCampaign(id);
        showToast(
          'success',
          updated.status === 'scheduled'
            ? 'Campaign approved and scheduled'
            : 'Campaign approved and running',
        );
      } catch (err) {
        showToast('error', err instanceof Error ? err.message : 'Failed to start campaign');
      }
    });
  };

  const handlePauseCampaign = async (id: string) => {
    if (!api) return;
    await withBusyId(id, async () => {
      try {
        await api.pauseCampaign(id);
        showToast('info', 'Campaign paused');
      } catch (err) {
        showToast('error', err instanceof Error ? err.message : 'Failed to pause campaign');
      }
    });
  };

  const handleResumeCampaign = async (id: string) => {
    if (!api) return;
    await withBusyId(id, async () => {
      try {
        await api.resumeCampaign(id);
        showToast('success', 'Campaign resumed');
      } catch (err) {
        showToast('error', err instanceof Error ? err.message : 'Failed to resume campaign');
      }
    });
  };

  const handleCancelCampaign = async (id: string) => {
    if (!api) return;
    await withBusyId(id, async () => {
      try {
        await api.cancelCampaign(id);
        showToast('info', 'Campaign cancelled');
      } catch (err) {
        showToast('error', err instanceof Error ? err.message : 'Failed to cancel campaign');
      }
    });
  };

  const handleCreateManualCampaign = async (input: CreateCampaignInput) => {
    if (!api) return;
    try {
      const created = await api.createManualCampaign(input);
      showToast('success', `Queued campaign "${created.name}" (${created.stats.total} recipients)`);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to create campaign');
      throw err;
    }
  };

  const handlePickAttachment = async (): Promise<MessageAttachment | null> => {
    if (!api) return null;
    try {
      return await api.pickAttachmentFile();
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Could not attach file');
      return null;
    }
  };

  const handleRotateMasterKey = async () => {
    if (!api) return;
    try {
      await api.rotateMasterApiKey();
      await refreshConfigs();
      showToast('success', 'Master API key rotated — snippets updated');
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to rotate API key');
    }
  };

  const handleCreateTemplate = async (input: CreateTemplateInput) => {
    if (!api) return;
    try {
      const tpl = await api.createTemplate(input);
      showToast('success', `Template "${tpl.name}" saved`);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to save template');
      throw err;
    }
  };

  const handleDeleteTemplate = async (id: string) => {
    if (!api) return;
    try {
      await api.deleteTemplate(id);
      showToast('info', 'Template deleted');
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to delete template');
    }
  };

  const handleCreateAgentProfile = async (input: CreateAgentProfileInput) => {
    if (!api) return;
    try {
      const profile = await api.createAgentProfile(input);
      showToast('success', `Created scoped key for "${profile.name}"`);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to create agent key');
      throw err;
    }
  };

  const handleUpdateAgentProfile = async (id: string, patch: UpdateAgentProfileInput) => {
    if (!api) return;
    try {
      await api.updateAgentProfile(id, patch);
      showToast('success', 'Agent profile updated');
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to update agent profile');
    }
  };

  const handleDeleteAgentProfile = async (id: string) => {
    if (!api) return;
    try {
      await api.deleteAgentProfile(id);
      showToast('info', 'Agent profile deleted');
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to delete agent profile');
    }
  };

  const handleCreateWebhook = async (input: CreateWebhookInput) => {
    if (!api) return;
    try {
      const wh = await api.createWebhook(input);
      showToast('success', `Webhook "${wh.name}" added`);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to create webhook');
      throw err;
    }
  };

  const handleToggleWebhook = async (id: string, enabled: boolean) => {
    if (!api) return;
    try {
      await api.toggleWebhook(id, enabled);
      showToast('info', enabled ? 'Webhook enabled' : 'Webhook paused');
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to update webhook');
    }
  };

  const handleDeleteWebhook = async (id: string) => {
    if (!api) return;
    try {
      await api.deleteWebhook(id);
      showToast('info', 'Webhook deleted');
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to delete webhook');
    }
  };

  const handleSimulateIncoming = async (input: SimulateIncomingInput) => {
    if (!api) return;
    setBusySimulate(true);
    try {
      const ev = await api.simulateIncomingMessage(input);
      showToast('info', `Incoming reply from ${ev.senderName} captured`);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to simulate reply');
      throw err;
    } finally {
      setBusySimulate(false);
    }
  };

  const handleQuickSimulateReply = async () => {
    const sample = QUICK_DEMO_REPLIES[demoReplyCursor.current % QUICK_DEMO_REPLIES.length];
    demoReplyCursor.current += 1;
    await handleSimulateIncoming(sample);
  };

  const handleUpdateSettings = async (patch: UpdateSafetySettingsInput) => {
    if (!api) return;
    setBusySavingSettings(true);
    try {
      await api.updateSettings(patch);
      showToast('success', 'Safety settings saved');
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to save settings');
    } finally {
      setBusySavingSettings(false);
    }
  };

  const handleCopy = async (text: string, label: string) => {
    try {
      if (api) {
        await api.copyToClipboard(text);
      } else if (navigator.clipboard) {
        await navigator.clipboard.writeText(text);
      }
      showToast('success', `${label} copied to clipboard`);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Copy failed');
    }
  };

  const handleTriggerDemo = async () => {
    if (!api) return;
    setBusyDemo(true);
    try {
      const result = await api.triggerDemoCampaign();
      showToast(
        'success',
        `Demo queued "${result.campaign.name}" (${result.campaign.stats.total} parents) + single & scheduled drafts`,
      );
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to run sample demo task');
    } finally {
      setBusyDemo(false);
    }
  };

  const pendingCount = useMemo(
    () => snapshot?.approvals.filter((a) => a.status === 'pending').length ?? 0,
    [snapshot],
  );

  const activeCampaignCount = useMemo(
    () =>
      snapshot?.campaigns.filter(
        (c) =>
          c.status === 'pending_approval' ||
          c.status === 'scheduled' ||
          c.status === 'running' ||
          c.status === 'paused',
      ).length ?? 0,
    [snapshot],
  );

  const incomingCount = snapshot?.incomingMessages?.length ?? 0;

  if (!api) {
    return (
      <div
        className="app-shell"
        style={{ justifyContent: 'center', alignItems: 'center', padding: 24 }}
      >
        <div className="empty-state">
          <div className="empty-icon">
            <Bot size={22} />
          </div>
          <p className="empty-title">WhatsAgent Preload Bridge Unavailable</p>
          <p className="empty-desc">
            Open the Control Center inside the WhatsAgent Electron desktop app to connect to the
            local WhatsApp bridge and agent gateway.
          </p>
        </div>
      </div>
    );
  }

  if (!snapshot) {
    return (
      <div className="app-shell" style={{ justifyContent: 'center', alignItems: 'center' }}>
        <div className="meta-row" style={{ gap: 8 }}>
          <span className="status-dot pulse" style={{ backgroundColor: 'var(--accent)' }} />
          <span>Starting WhatsAgent Control Center…</span>
        </div>
      </div>
    );
  }

  if (sidebarMode === 'collapsed') {
    const expandToTab = (tab: TabId) => {
      setActiveTab(tab);
      void updateSidebar(lastExpandedMode);
    };

    return (
      <div className="collapsed-rail">
        <button
          type="button"
          className="rail-logo"
          title="Expand WhatsAgent Control Center (Ctrl+B)"
          onClick={() => void updateSidebar(lastExpandedMode)}
        >
          <Bot size={18} strokeWidth={2.4} />
          <span
            className="rail-status-dot"
            style={{ backgroundColor: STATUS_DOT_COLOR[snapshot.bridge.state] }}
          />
        </button>

        <button
          type="button"
          className="rail-btn"
          title="Expand panel (Ctrl+B)"
          onClick={() => void updateSidebar(lastExpandedMode)}
        >
          <PanelRightOpen size={16} />
        </button>

        <div className="rail-divider" />

        <button
          type="button"
          className={`rail-btn ${activeTab === 'approvals' ? 'active' : ''}`}
          title={`Approvals (${pendingCount} pending) · Ctrl+1`}
          onClick={() => expandToTab('approvals')}
        >
          <CheckCircle2 size={17} />
          {pendingCount > 0 && <span className="rail-badge">{pendingCount}</span>}
        </button>

        <button
          type="button"
          className={`rail-btn ${activeTab === 'campaigns' ? 'active' : ''}`}
          title={`Campaigns (${activeCampaignCount} active) · Ctrl+2`}
          onClick={() => expandToTab('campaigns')}
        >
          <Megaphone size={17} />
          {activeCampaignCount > 0 && <span className="rail-badge">{activeCampaignCount}</span>}
        </button>

        <button
          type="button"
          className={`rail-btn ${activeTab === 'inbox' ? 'active' : ''}`}
          title={`Inbox & Templates (${incomingCount} replies) · Ctrl+3`}
          onClick={() => expandToTab('inbox')}
        >
          <Inbox size={17} />
          {incomingCount > 0 && <span className="rail-badge">{incomingCount}</span>}
        </button>

        <button
          type="button"
          className={`rail-btn ${activeTab === 'connect' ? 'active' : ''}`}
          title="Connect AI Agents & Webhooks · Ctrl+4"
          onClick={() => expandToTab('connect')}
        >
          <Plug size={17} />
        </button>

        <button
          type="button"
          className={`rail-btn ${activeTab === 'activity' ? 'active' : ''}`}
          title="Activity Audit Log · Ctrl+5"
          onClick={() => expandToTab('activity')}
        >
          <Activity size={17} />
        </button>

        <button
          type="button"
          className={`rail-btn ${activeTab === 'safety' ? 'active' : ''}`}
          title="Safety & Preferences · Ctrl+6"
          onClick={() => expandToTab('safety')}
        >
          <Shield size={17} />
        </button>
      </div>
    );
  }

  return (
    <div className="app-shell">
      <HeaderBar
        bridge={snapshot.bridge}
        gateway={snapshot.gateway}
        activeTab={activeTab}
        pendingCount={pendingCount}
        activeCampaignCount={activeCampaignCount}
        incomingCount={incomingCount}
        sidebarMode={sidebarMode}
        theme={activeTheme}
        onSelectTab={setActiveTab}
        onCycleTheme={() => void handleCycleTheme()}
        onReloadWhatsApp={handleReloadWhatsApp}
        onToggleWide={() => void updateSidebar(sidebarMode === 'wide' ? 'normal' : 'wide')}
        onCollapse={() => void updateSidebar('collapsed')}
      />

      <main className="app-body">
        {activeTab === 'approvals' && (
          <ApprovalsTab
            snapshot={snapshot}
            busyIds={busyIds}
            busyBulk={busyBulk}
            busyDemo={busyDemo}
            busySimulate={busySimulate}
            onApprove={handleApprove}
            onReject={handleReject}
            onEdit={handleEdit}
            onApproveAll={handleApproveAll}
            onOpenChat={handleOpenChat}
            onTriggerDemo={handleTriggerDemo}
            onQuickSimulateReply={handleQuickSimulateReply}
            onGoConnect={() => setActiveTab('connect')}
          />
        )}

        {activeTab === 'campaigns' && (
          <CampaignsTab
            snapshot={snapshot}
            busyIds={busyIds}
            busyDemo={busyDemo}
            onApproveCampaign={handleApproveCampaign}
            onPauseCampaign={handlePauseCampaign}
            onResumeCampaign={handleResumeCampaign}
            onCancelCampaign={handleCancelCampaign}
            onCreateManualCampaign={handleCreateManualCampaign}
            onPickAttachment={handlePickAttachment}
            onTriggerDemo={handleTriggerDemo}
          />
        )}

        {activeTab === 'inbox' && (
          <TemplatesAndInboxTab
            snapshot={snapshot}
            onSimulateIncoming={handleSimulateIncoming}
            onCreateTemplate={handleCreateTemplate}
            onDeleteTemplate={handleDeleteTemplate}
            onOpenChat={handleOpenChat}
            onCopy={handleCopy}
          />
        )}

        {activeTab === 'connect' && (
          <AgentConnectTab
            gateway={snapshot.gateway}
            agentProfiles={snapshot.agentProfiles ?? []}
            webhooks={snapshot.webhooks ?? []}
            configs={configs}
            integrations={integrations}
            onRefreshConfigs={refreshConfigs}
            onRefreshIntegrations={refreshIntegrations}
            onInstallIntegration={handleInstallIntegration}
            onBrowseAndInstallIntegration={handleBrowseAndInstallIntegration}
            onUninstallIntegration={handleUninstallIntegration}
            onRestartClaude={handleRestartClaude}
            onRotateMasterKey={handleRotateMasterKey}
            onCreateAgentProfile={handleCreateAgentProfile}
            onUpdateAgentProfile={handleUpdateAgentProfile}
            onDeleteAgentProfile={handleDeleteAgentProfile}
            onCreateWebhook={handleCreateWebhook}
            onToggleWebhook={handleToggleWebhook}
            onDeleteWebhook={handleDeleteWebhook}
            onCopy={handleCopy}
          />
        )}

        {activeTab === 'activity' && <ActivityTab logs={snapshot.auditLogs} />}

        {activeTab === 'safety' && (
          <SettingsTab
            snapshot={snapshot}
            saving={busySavingSettings}
            onUpdateSettings={handleUpdateSettings}
          />
        )}
      </main>

      {toast && (
        <div key={toast.id} className={`toast ${toast.kind}`} role="status">
          <span>{toast.message}</span>
          <button
            type="button"
            className="icon-btn"
            style={{ width: 20, height: 20, color: 'inherit' }}
            onClick={() => setToast(null)}
          >
            <X size={13} />
          </button>
        </div>
      )}
    </div>
  );
};
