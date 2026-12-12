import React, { useEffect, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Eye,
  EyeOff,
  FolderOpen,
  KeyRound,
  Plug,
  Plus,
  RefreshCw,
  RotateCw,
  Server,
  Shield,
  Sparkles,
  Terminal,
  Trash2,
  Unplug,
  Webhook,
  X,
} from 'lucide-react';
import type {
  AgentInstallResult,
  AgentIntegrationId,
  AgentIntegrationStatus,
  AgentPermissionScope,
  AgentProfile,
  AgentRestartResult,
  GatewayConfig,
  WebhookEventType,
  WebhookSubscription,
} from '../../shared/types';
import type {
  CreateAgentProfileInput,
  CreateWebhookInput,
  UpdateAgentProfileInput,
} from '../../shared/schemas';
import type { AgentConfigBundle } from '../../shared/service-interface';
import { formatTimeAgo } from '../types';

interface AgentConnectTabProps {
  gateway: GatewayConfig;
  agentProfiles: AgentProfile[];
  webhooks: WebhookSubscription[];
  configs: AgentConfigBundle | null;
  integrations: AgentIntegrationStatus[];
  onRefreshConfigs: () => Promise<void>;
  onRefreshIntegrations: () => Promise<void>;
  onInstallIntegration: (
    id: AgentIntegrationId,
    customConfigPath?: string,
  ) => Promise<AgentInstallResult | null>;
  onBrowseAndInstallIntegration: (id: AgentIntegrationId) => Promise<AgentInstallResult | null>;
  onUninstallIntegration: (id: AgentIntegrationId) => Promise<void>;
  onRestartClaude: () => Promise<AgentRestartResult | null>;
  onRotateMasterKey: () => Promise<void>;
  onCreateAgentProfile: (input: CreateAgentProfileInput) => Promise<void>;
  onUpdateAgentProfile: (id: string, patch: UpdateAgentProfileInput) => Promise<void>;
  onDeleteAgentProfile: (id: string) => Promise<void>;
  onCreateWebhook: (input: CreateWebhookInput) => Promise<void>;
  onToggleWebhook: (id: string, enabled: boolean) => Promise<void>;
  onDeleteWebhook: (id: string) => Promise<void>;
  onCopy: (text: string, label: string) => Promise<void>;
}

type ClientTab =
  | 'claudeDesktop'
  | 'claudeCode'
  | 'cursor'
  | 'geminiCli'
  | 'codex'
  | 'curl'
  | 'skill';

interface ClientMeta {
  id: ClientTab;
  label: string;
  fileHint: string;
  field: keyof AgentConfigBundle;
}

const CLIENT_TABS: ClientMeta[] = [
  {
    id: 'claudeDesktop',
    label: 'Claude Desktop',
    fileHint: 'Add to claude_desktop_config.json',
    field: 'claudeDesktopJson',
  },
  {
    id: 'claudeCode',
    label: 'Claude Code',
    fileHint: 'Run once in your terminal to register the MCP server',
    field: 'claudeCodeCommand',
  },
  {
    id: 'cursor',
    label: 'Cursor',
    fileHint: 'Add to .cursor/mcp.json or global Cursor MCP settings',
    field: 'cursorMcpJson',
  },
  {
    id: 'geminiCli',
    label: 'Gemini CLI',
    fileHint: 'Add to ~/.gemini/settings.json',
    field: 'geminiCliJson',
  },
  {
    id: 'codex',
    label: 'Codex',
    fileHint: 'Add to ~/.codex/config.toml',
    field: 'codexToml',
  },
  {
    id: 'curl',
    label: 'REST / curl',
    fileHint: 'Universal HTTP REST API for custom scripts & OpenAI/LangChain tools',
    field: 'curlExample',
  },
  {
    id: 'skill',
    label: 'SKILL.md',
    fileHint: 'Drop into any agent skills folder (OpenClaw, Claude, Codex, Antigravity)',
    field: 'skillMarkdown',
  },
];

const SCOPE_LABELS: Record<AgentPermissionScope, string> = {
  read_only: 'Read Only',
  draft_only: 'Draft Only',
  trusted_auto_send: 'Trusted Auto-Send',
};

const ALL_WEBHOOK_EVENTS: WebhookEventType[] = [
  'message.received',
  'approval.created',
  'approval.updated',
  'campaign.updated',
  'connection.changed',
];

function maskSecret(secret: string): string {
  if (!secret) return 'Not generated';
  if (secret.length <= 12) return '••••••••••••';
  return `${secret.slice(0, 6)}${'•'.repeat(10)}${secret.slice(-4)}`;
}

export const AgentConnectTab: React.FC<AgentConnectTabProps> = ({
  gateway,
  agentProfiles,
  webhooks,
  configs,
  integrations,
  onRefreshConfigs,
  onRefreshIntegrations,
  onInstallIntegration,
  onBrowseAndInstallIntegration,
  onUninstallIntegration,
  onRestartClaude,
  onRotateMasterKey,
  onCreateAgentProfile,
  onUpdateAgentProfile,
  onDeleteAgentProfile,
  onCreateWebhook,
  onToggleWebhook,
  onDeleteWebhook,
  onCopy,
}) => {
  const [selectedClient, setSelectedClient] = useState<ClientTab>('claudeDesktop');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showUndetectedApps, setShowUndetectedApps] = useState(false);
  const [busyInstallId, setBusyInstallId] = useState<AgentIntegrationId | null>(null);
  const [busyRestartClaude, setBusyRestartClaude] = useState(false);
  const [lastInstallNotice, setLastInstallNotice] = useState<AgentInstallResult | null>(null);
  const [showKey, setShowKey] = useState(false);
  const [confirmRotate, setConfirmRotate] = useState(false);
  const [busyRotate, setBusyRotate] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Per-agent profile form
  const [showNewAgent, setShowNewAgent] = useState(false);
  const [agentName, setAgentName] = useState('');
  const [agentDesc, setAgentDesc] = useState('');
  const [agentScope, setAgentScope] = useState<AgentPermissionScope>('draft_only');
  const [busyAgent, setBusyAgent] = useState(false);

  // Webhook form
  const [showNewWebhook, setShowNewWebhook] = useState(false);
  const [whName, setWhName] = useState('');
  const [whUrl, setWhUrl] = useState('http://127.0.0.1:8080/whatsagent-webhook');
  const [whSecret, setWhSecret] = useState('');
  const [whEvents, setWhEvents] = useState<WebhookEventType[]>([
    'message.received',
    'approval.created',
  ]);
  const [busyWh, setBusyWh] = useState(false);

  useEffect(() => {
    if (!configs) {
      void onRefreshConfigs();
    }
  }, [configs, onRefreshConfigs]);

  useEffect(() => {
    void onRefreshIntegrations();
  }, [onRefreshIntegrations]);

  const handleQuickConnect = async (id: AgentIntegrationId) => {
    setBusyInstallId(id);
    try {
      const result = await onInstallIntegration(id);
      if (result) {
        setLastInstallNotice(result);
      }
    } finally {
      setBusyInstallId(null);
    }
  };

  const handleBrowseConnect = async (id: AgentIntegrationId) => {
    setBusyInstallId(id);
    try {
      const result = await onBrowseAndInstallIntegration(id);
      if (result) {
        setLastInstallNotice(result);
      }
    } finally {
      setBusyInstallId(null);
    }
  };

  const handleQuickDisconnect = async (id: AgentIntegrationId) => {
    setBusyInstallId(id);
    try {
      await onUninstallIntegration(id);
      if (lastInstallNotice?.id === id) {
        setLastInstallNotice(null);
      }
    } finally {
      setBusyInstallId(null);
    }
  };

  const handleClickRestartClaude = async () => {
    setBusyRestartClaude(true);
    try {
      await onRestartClaude();
    } finally {
      setBusyRestartClaude(false);
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setConfirmRotate(false);
        setShowNewAgent(false);
        setShowNewWebhook(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleCopy = async (text: string, id: string, label: string) => {
    await onCopy(text, label);
    setCopiedKey(id);
    window.setTimeout(() => {
      setCopiedKey((current) => (current === id ? null : current));
    }, 1800);
  };

  const handleConfirmRotate = async () => {
    setBusyRotate(true);
    try {
      await onRotateMasterKey();
      setConfirmRotate(false);
    } finally {
      setBusyRotate(false);
    }
  };

  const handleAddAgent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!agentName.trim()) return;
    setBusyAgent(true);
    try {
      await onCreateAgentProfile({
        name: agentName.trim(),
        description: agentDesc.trim() || undefined,
        scope: agentScope,
      });
      setAgentName('');
      setAgentDesc('');
      setAgentScope('draft_only');
      setShowNewAgent(false);
    } finally {
      setBusyAgent(false);
    }
  };

  const toggleWhEvent = (ev: WebhookEventType) => {
    setWhEvents((prev) =>
      prev.includes(ev) ? prev.filter((item) => item !== ev) : [...prev, ev],
    );
  };

  const handleAddWebhook = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!whName.trim() || !whUrl.trim() || whEvents.length === 0) return;
    setBusyWh(true);
    try {
      await onCreateWebhook({
        name: whName.trim(),
        url: whUrl.trim(),
        events: whEvents,
        secret: whSecret.trim().length >= 8 ? whSecret.trim() : undefined,
        enabled: true,
      });
      setWhName('');
      setWhUrl('http://127.0.0.1:8080/whatsagent-webhook');
      setWhSecret('');
      setWhEvents(['message.received', 'approval.created']);
      setShowNewWebhook(false);
    } finally {
      setBusyWh(false);
    }
  };

  const activeMeta = CLIENT_TABS.find((c) => c.id === selectedClient) ?? CLIENT_TABS[0];
  const snippet = configs ? configs[activeMeta.field] : 'Loading agent configurations…';
  const claudeIntegration = integrations.find((item) => item.id === 'claude-desktop');
  const otherIntegrations = integrations.filter((item) => item.id !== 'claude-desktop');
  const detectedOthers = otherIntegrations.filter((item) => item.detected || item.configured);
  const undetectedOthers = otherIntegrations.filter((item) => !item.detected && !item.configured);
  const claudeDetectedOrConnected = Boolean(
    claudeIntegration?.detected || claudeIntegration?.configured,
  );

  return (
    <>
      {/* 1-Click Quick Connect Hero (Non-Technical First) */}
      <section className="card highlight quick-connect-hero">
        <div className="card-header">
          <div>
            <h3 className="card-title">
              <Sparkles size={15} style={{ color: 'var(--accent-hover)' }} />
              One-Click AI Connect
            </h3>
            <p className="card-subtitle">
              Connect your AI assistant automatically — no code or config files to edit.
            </p>
          </div>
          <button
            type="button"
            className="icon-btn"
            title="Re-check installed AI apps"
            onClick={() => void onRefreshIntegrations()}
          >
            <RefreshCw size={13} />
          </button>
        </div>

        {/* Featured Big Card for Claude Desktop / Cowork when detected or connected */}
        {claudeDetectedOrConnected ? (
          <div
            className={`quick-connect-featured ${claudeIntegration?.configured ? 'connected' : ''}`}
          >
            <div className="quick-connect-row">
              <div style={{ minWidth: 0 }}>
                <div className="quick-connect-title-row">
                  <span className="quick-connect-name">Claude Desktop / Cowork</span>
                  {claudeIntegration?.configured ? (
                    <span className="badge badge-success">
                      <CheckCircle2 size={11} /> Connected
                    </span>
                  ) : (
                    <span className="badge badge-info">Recommended · Detected</span>
                  )}
                </div>
                <p className="quick-connect-desc">
                  Lets Claude read chats, attach PDFs &amp; images, and draft WhatsApp messages for
                  your approval — safely isolated with Draft-Only permission.
                </p>
              </div>
            </div>

            <div className="quick-connect-actions">
              <button
                type="button"
                className="btn btn-primary"
                style={{ flex: 1 }}
                disabled={busyInstallId === 'claude-desktop'}
                onClick={() => void handleQuickConnect('claude-desktop')}
              >
                <Plug size={14} />
                {busyInstallId === 'claude-desktop'
                  ? 'Connecting…'
                  : claudeIntegration?.configured
                    ? 'Reconnect / Repair'
                    : 'Connect Claude Cowork'}
              </button>

              {claudeIntegration?.configured && (
                <>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={busyRestartClaude}
                    onClick={() => void handleClickRestartClaude()}
                    title="Quit and reopen Claude Desktop so it loads WhatsAgent right away"
                  >
                    <RotateCw size={13} />
                    {busyRestartClaude ? 'Restarting…' : 'Restart Claude'}
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    disabled={busyInstallId === 'claude-desktop'}
                    onClick={() => void handleQuickDisconnect('claude-desktop')}
                    title="Disconnect WhatsAgent from Claude Desktop"
                  >
                    <Unplug size={13} style={{ color: 'var(--danger)' }} />
                  </button>
                </>
              )}
            </div>

            <div className="meta-row" style={{ justifyContent: 'space-between' }}>
              <button
                type="button"
                className="locate-link-btn"
                disabled={busyInstallId === 'claude-desktop'}
                onClick={() => void handleBrowseConnect('claude-desktop')}
              >
                <FolderOpen size={12} />
                Point to a custom Claude config file…
              </button>
            </div>

            {lastInstallNotice?.id === 'claude-desktop' && (
              <div className="quick-connect-banner">
                <CheckCircle2 size={14} style={{ flexShrink: 0, marginTop: 1 }} />
                <div style={{ minWidth: 0 }}>
                  <strong>Saved to Claude Desktop!</strong> Click <strong>Restart Claude</strong>{' '}
                  above (or right-click Claude in your taskbar tray → Quit → Reopen), then ask
                  Claude: <em>&ldquo;Check my WhatsAgent status&rdquo;</em>.
                  {lastInstallNotice.writtenTargets &&
                    lastInstallNotice.writtenTargets.length > 0 && (
                      <div style={{ marginTop: 6, fontSize: 11, opacity: 0.9 }}>
                        {lastInstallNotice.writtenTargets.map((t) => (
                          <div key={t.path} className="mono" style={{ wordBreak: 'break-all' }}>
                            ✓ {t.label}: {t.path}
                          </div>
                        ))}
                      </div>
                    )}
                </div>
              </div>
            )}
          </div>
        ) : (
          /* Compact fallback when Claude Desktop is NOT detected on this PC */
          <div className="quick-connect-item" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
            <div className="quick-connect-title-row">
              <span className="quick-connect-item-name">Claude Desktop / Cowork</span>
              <span className="badge badge-neutral">Not detected</span>
            </div>
            <div className="quick-connect-item-sub">
              Claude Desktop wasn&apos;t found automatically on this PC. If it&apos;s installed in a
              custom folder, pick its <span className="mono">claude_desktop_config.json</span> file
              manually.
            </div>
            <div className="quick-connect-actions">
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={busyInstallId === 'claude-desktop'}
                onClick={() => void handleBrowseConnect('claude-desktop')}
              >
                <FolderOpen size={13} />
                {busyInstallId === 'claude-desktop' ? 'Saving…' : 'Locate Claude Config…'}
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={busyInstallId === 'claude-desktop'}
                onClick={() => void handleQuickConnect('claude-desktop')}
              >
                Create Default Config
              </button>
            </div>
          </div>
        )}

        {/* Detected Other AI Apps */}
        {detectedOthers.length > 0 && (
          <div className="quick-connect-list">
            {detectedOthers.map((item) => {
              const busy = busyInstallId === item.id;
              return (
                <div key={item.id} className="quick-connect-item">
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div className="quick-connect-title-row">
                      <span className="quick-connect-item-name">{item.name}</span>
                      {item.configured ? (
                        <span className="badge badge-success">Connected</span>
                      ) : (
                        <span className="badge badge-info">Detected</span>
                      )}
                    </div>
                    <div className="quick-connect-item-sub">{item.subtitle}</div>
                    <button
                      type="button"
                      className="locate-link-btn"
                      style={{ marginTop: 4 }}
                      disabled={busy}
                      onClick={() => void handleBrowseConnect(item.id)}
                    >
                      <FolderOpen size={11} />
                      Locate config manually…
                    </button>
                  </div>
                  <div className="card-actions" style={{ flexShrink: 0 }}>
                    <button
                      type="button"
                      className={`btn btn-sm ${item.configured ? 'btn-secondary' : 'btn-primary'}`}
                      disabled={busy}
                      onClick={() => void handleQuickConnect(item.id)}
                    >
                      {busy ? 'Saving…' : item.configured ? 'Update' : 'Connect'}
                    </button>
                    {item.configured && (
                      <button
                        type="button"
                        className="icon-btn"
                        disabled={busy}
                        title={`Disconnect ${item.name}`}
                        onClick={() => void handleQuickDisconnect(item.id)}
                      >
                        <Unplug size={13} style={{ color: 'var(--danger)' }} />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Collapsible Not-Detected Other AI Apps */}
        {undetectedOthers.length > 0 && (
          <div>
            <button
              type="button"
              className="locate-link-btn"
              style={{ textDecoration: 'none', fontSize: 11.5 }}
              onClick={() => setShowUndetectedApps((v) => !v)}
            >
              {showUndetectedApps ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              Other AI apps not detected on this PC ({undetectedOthers.length})
            </button>
            {showUndetectedApps && (
              <div className="quick-connect-list" style={{ marginTop: 8 }}>
                {undetectedOthers.map((item) => {
                  const busy = busyInstallId === item.id;
                  return (
                    <div key={item.id} className="quick-connect-item">
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div className="quick-connect-title-row">
                          <span className="quick-connect-item-name">{item.name}</span>
                        </div>
                        <div className="quick-connect-item-sub">{item.subtitle}</div>
                      </div>
                      <div className="card-actions" style={{ flexShrink: 0 }}>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          disabled={busy}
                          onClick={() => void handleBrowseConnect(item.id)}
                          title={`Browse for ${item.name} config file`}
                        >
                          <FolderOpen size={12} />
                          Locate…
                        </button>
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          disabled={busy}
                          onClick={() => void handleQuickConnect(item.id)}
                        >
                          {busy ? 'Saving…' : 'Connect'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Collapsible Advanced / Developer Section */}
      <button
        type="button"
        className="advanced-toggle-btn"
        onClick={() => setShowAdvanced((v) => !v)}
      >
        {showAdvanced ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        <span>Advanced &amp; Manual Developer Setup</span>
        <span className="badge badge-neutral" style={{ marginLeft: 'auto' }}>
          {gateway.running ? `Port ${gateway.port}` : 'Stopped'} · {agentProfiles.length} keys
        </span>
      </button>

      {showAdvanced && (
      <>
      <section className="card highlight">
        <div className="card-header">
          <div>
            <h3 className="card-title">
              <Server size={14} style={{ color: 'var(--accent-hover)' }} />
              Local Agent Gateway
            </h3>
            <p className="card-subtitle">
              Bound strictly to localhost (<span className="mono">{gateway.host}</span>) with
              Bearer API key auth.
            </p>
          </div>
          <span className={`badge ${gateway.running ? 'badge-ok' : 'badge-error'}`}>
            {gateway.running ? 'Online' : 'Offline'}
          </span>
        </div>

        <div className="kv-list">
          <div className="kv-row">
            <span className="kv-label">Base URL</span>
            <span className="kv-value" title={gateway.baseUrl}>
              {gateway.baseUrl}
            </span>
            <button
              type="button"
              className="icon-btn"
              title="Copy Base URL"
              onClick={() => handleCopy(gateway.baseUrl, 'baseUrl', 'Base URL')}
            >
              {copiedKey === 'baseUrl' ? (
                <Check size={13} style={{ color: 'var(--accent-hover)' }} />
              ) : (
                <Copy size={13} />
              )}
            </button>
          </div>

          <div className="kv-row">
            <span className="kv-label">MCP Stream</span>
            <span className="kv-value" title={gateway.mcpUrl}>
              {gateway.mcpUrl}
            </span>
            <button
              type="button"
              className="icon-btn"
              title="Copy MCP Endpoint"
              onClick={() => handleCopy(gateway.mcpUrl, 'mcpUrl', 'MCP URL')}
            >
              {copiedKey === 'mcpUrl' ? (
                <Check size={13} style={{ color: 'var(--accent-hover)' }} />
              ) : (
                <Copy size={13} />
              )}
            </button>
          </div>

          <div className="kv-row">
            <span className="kv-label">OpenAPI</span>
            <span className="kv-value" title={gateway.openApiUrl}>
              {gateway.openApiUrl}
            </span>
            <button
              type="button"
              className="icon-btn"
              title="Copy OpenAPI Spec URL"
              onClick={() => handleCopy(gateway.openApiUrl, 'openApiUrl', 'OpenAPI URL')}
            >
              {copiedKey === 'openApiUrl' ? (
                <Check size={13} style={{ color: 'var(--accent-hover)' }} />
              ) : (
                <Copy size={13} />
              )}
            </button>
          </div>

          <div className="kv-row">
            <span
              className="kv-label"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
            >
              <KeyRound size={11} />
              Master Key
            </span>
            <span className="kv-value">
              {showKey ? gateway.apiKey : maskSecret(gateway.apiKey)}
            </span>
            <div className="card-actions" style={{ gap: 2 }}>
              <button
                type="button"
                className="icon-btn"
                title={showKey ? 'Hide API Key' : 'Reveal API Key'}
                onClick={() => setShowKey((v) => !v)}
              >
                {showKey ? <EyeOff size={13} /> : <Eye size={13} />}
              </button>
              <button
                type="button"
                className="icon-btn"
                title="Copy Master API Key"
                onClick={() => handleCopy(gateway.apiKey, 'apiKey', 'Master API Key')}
              >
                {copiedKey === 'apiKey' ? (
                  <Check size={13} style={{ color: 'var(--accent-hover)' }} />
                ) : (
                  <Copy size={13} />
                )}
              </button>
              <button
                type="button"
                className="icon-btn"
                title="Rotate Master API Key"
                onClick={() => setConfirmRotate((v) => !v)}
              >
                <RefreshCw size={13} style={{ color: confirmRotate ? 'var(--warn)' : undefined }} />
              </button>
            </div>
          </div>
        </div>

        {confirmRotate && (
          <div className="callout warn" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
            <span>
              Rotating invalidates the current Master API key immediately for agents using it.
            </span>
            <div className="card-actions" style={{ flexShrink: 0 }}>
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                onClick={() => setConfirmRotate(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-warn-soft btn-xs"
                disabled={busyRotate}
                onClick={handleConfirmRotate}
              >
                {busyRotate ? 'Rotating…' : 'Confirm Rotate'}
              </button>
            </div>
          </div>
        )}
      </section>

      <section className="card">
        <div className="card-header">
          <div>
            <h3 className="card-title">
              <Terminal size={14} style={{ color: 'var(--info)' }} />
              1-Click Agent Setup
            </h3>
            <p className="card-subtitle">
              Connect any MCP client, coding agent, or HTTP workflow in seconds.
            </p>
          </div>
        </div>

        <div className="subtab-bar">
          {CLIENT_TABS.map((client) => (
            <button
              key={client.id}
              type="button"
              className={`filter-pill ${selectedClient === client.id ? 'active' : ''}`}
              onClick={() => setSelectedClient(client.id)}
            >
              {client.label}
            </button>
          ))}
        </div>

        <div className="code-block-wrap">
          <div className="code-block-header">
            <span>{activeMeta.fileHint}</span>
            <button
              type="button"
              className="btn btn-primary btn-xs"
              disabled={!configs}
              onClick={() => handleCopy(snippet, activeMeta.id, `${activeMeta.label} config`)}
            >
              {copiedKey === activeMeta.id ? (
                <>
                  <Check size={12} />
                  Copied
                </>
              ) : (
                <>
                  <Copy size={12} />
                  Copy
                </>
              )}
            </button>
          </div>
          <pre className="code-pre">{snippet}</pre>
        </div>
      </section>

      <section className="card">
        <div className="card-header">
          <div>
            <h3 className="card-title">
              <Shield size={14} style={{ color: 'var(--accent-hover)' }} />
              Per-Agent API Keys & Scopes ({agentProfiles.length})
            </h3>
            <p className="card-subtitle">
              Issue scoped credentials so each agent only has the permissions it needs.
            </p>
          </div>
          <button
            type="button"
            className={`btn btn-xs ${showNewAgent ? 'btn-secondary' : 'btn-primary'}`}
            onClick={() => setShowNewAgent((v) => !v)}
          >
            {showNewAgent ? <X size={12} /> : <Plus size={12} />}
            {showNewAgent ? 'Close' : 'New Key'}
          </button>
        </div>

        {showNewAgent && (
          <form className="subcard form-stack" onSubmit={handleAddAgent}>
            <div className="form-row">
              <div className="form-field">
                <label className="form-label">Agent Name</label>
                <input
                  type="text"
                  className="field-input"
                  placeholder="e.g. Claude Desktop, Read-Only Auditor"
                  value={agentName}
                  onChange={(e) => setAgentName(e.target.value)}
                  required
                />
              </div>
              <div className="form-field">
                <label className="form-label">Permission Scope</label>
                <select
                  className="field-select"
                  value={agentScope}
                  onChange={(e) => setAgentScope(e.target.value as AgentPermissionScope)}
                >
                  <option value="read_only">Read Only</option>
                  <option value="draft_only">Draft Only (HITL Required)</option>
                  <option value="trusted_auto_send">Trusted Auto-Send (Allowlist)</option>
                </select>
              </div>
            </div>

            <div className="form-field">
              <label className="form-label">Description (optional)</label>
              <input
                type="text"
                className="field-input"
                placeholder="What this agent is authorized to do"
                value={agentDesc}
                onChange={(e) => setAgentDesc(e.target.value)}
              />
            </div>

            <div className="card-actions" style={{ justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                onClick={() => setShowNewAgent(false)}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="btn btn-primary btn-xs"
                disabled={busyAgent || !agentName.trim()}
              >
                {busyAgent ? 'Creating…' : 'Create Agent Key'}
              </button>
            </div>
          </form>
        )}

        {agentProfiles.length === 0 ? (
          <p className="card-subtitle" style={{ margin: 0 }}>
            No per-agent profiles yet. Create scoped keys for Claude, Cursor, Gemini, or read-only
            monitors.
          </p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
            {agentProfiles.map((profile) => (
              <div key={profile.id} className="subcard">
                <div className="subcard-header">
                  <div style={{ minWidth: 0 }}>
                    <div className="meta-row">
                      <strong style={{ color: 'var(--text-primary)', fontSize: 12.5 }}>
                        {profile.name}
                      </strong>
                      <span className={`badge badge-scope-${profile.scope}`}>
                        {SCOPE_LABELS[profile.scope]}
                      </span>
                      {!profile.enabled && <span className="badge badge-rejected">Disabled</span>}
                    </div>
                    {profile.description && (
                      <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>
                        {profile.description}
                      </div>
                    )}
                    <div className="meta-row" style={{ marginTop: 4 }}>
                      <span className="mono">{maskSecret(profile.apiKey)}</span>
                      <span>· {profile.requestCount} reqs</span>
                      {profile.lastUsedAt && <span>· used {formatTimeAgo(profile.lastUsedAt)}</span>}
                    </div>
                  </div>

                  <div className="card-actions" style={{ flexShrink: 0 }}>
                    <button
                      type="button"
                      className="icon-btn"
                      title="Copy agent API key"
                      onClick={() =>
                        handleCopy(profile.apiKey, `agent-${profile.id}`, `${profile.name} key`)
                      }
                    >
                      {copiedKey === `agent-${profile.id}` ? (
                        <Check size={13} style={{ color: 'var(--accent-hover)' }} />
                      ) : (
                        <Copy size={13} />
                      )}
                    </button>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={profile.enabled}
                      className={`toggle ${profile.enabled ? 'on' : ''}`}
                      title={profile.enabled ? 'Disable agent key' : 'Enable agent key'}
                      onClick={() => onUpdateAgentProfile(profile.id, { enabled: !profile.enabled })}
                    >
                      <span className="toggle-thumb" />
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      title="Delete agent key"
                      onClick={() => onDeleteAgentProfile(profile.id)}
                    >
                      <Trash2 size={13} style={{ color: 'var(--danger)' }} />
                    </button>
                  </div>
                </div>

                <div className="form-row" style={{ alignItems: 'center' }}>
                  <span style={{ fontSize: 11, color: 'var(--text-muted)', flex: '0 0 auto' }}>
                    Scope:
                  </span>
                  <select
                    className="field-select"
                    style={{ padding: '4px 7px', fontSize: 11.5 }}
                    value={profile.scope}
                    onChange={(e) =>
                      onUpdateAgentProfile(profile.id, {
                        scope: e.target.value as AgentPermissionScope,
                      })
                    }
                  >
                    <option value="read_only">Read Only</option>
                    <option value="draft_only">Draft Only (HITL)</option>
                    <option value="trusted_auto_send">Trusted Auto-Send</option>
                  </select>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="card">
        <div className="card-header">
          <div>
            <h3 className="card-title">
              <Webhook size={14} style={{ color: 'var(--info)' }} />
              Local Webhooks ({webhooks.length})
            </h3>
            <p className="card-subtitle">
              Push real-time events (with optional HMAC-SHA256 signature) to local agent services.
            </p>
          </div>
          <button
            type="button"
            className={`btn btn-xs ${showNewWebhook ? 'btn-secondary' : 'btn-primary'}`}
            onClick={() => setShowNewWebhook((v) => !v)}
          >
            {showNewWebhook ? <X size={12} /> : <Plus size={12} />}
            {showNewWebhook ? 'Close' : 'Add Webhook'}
          </button>
        </div>

        {showNewWebhook && (
          <form className="subcard form-stack" onSubmit={handleAddWebhook}>
            <div className="form-row">
              <div className="form-field">
                <label className="form-label">Name</label>
                <input
                  type="text"
                  className="field-input"
                  placeholder="e.g. Local Agent Listener"
                  value={whName}
                  onChange={(e) => setWhName(e.target.value)}
                  required
                />
              </div>
              <div className="form-field">
                <label className="form-label">HMAC Secret (optional, 8+ chars)</label>
                <input
                  type="text"
                  className="field-input mono"
                  placeholder="optional-signing-secret"
                  value={whSecret}
                  onChange={(e) => setWhSecret(e.target.value)}
                />
              </div>
            </div>

            <div className="form-field">
              <label className="form-label">Target URL</label>
              <input
                type="url"
                className="field-input mono"
                placeholder="http://127.0.0.1:8080/webhook"
                value={whUrl}
                onChange={(e) => setWhUrl(e.target.value)}
                required
              />
            </div>

            <div className="form-field">
              <label className="form-label">Subscribed Events ({whEvents.length})</label>
              <div className="event-checkbox-grid">
                {ALL_WEBHOOK_EVENTS.map((ev) => {
                  const selected = whEvents.includes(ev);
                  return (
                    <button
                      key={ev}
                      type="button"
                      className={`event-toggle-pill ${selected ? 'selected' : ''}`}
                      onClick={() => toggleWhEvent(ev)}
                    >
                      {selected ? <Check size={11} /> : null}
                      {ev}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="card-actions" style={{ justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                onClick={() => setShowNewWebhook(false)}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="btn btn-primary btn-xs"
                disabled={busyWh || !whName.trim() || !whUrl.trim() || whEvents.length === 0}
              >
                {busyWh ? 'Saving…' : 'Save Webhook'}
              </button>
            </div>
          </form>
        )}

        {webhooks.length === 0 ? (
          <p className="card-subtitle" style={{ margin: 0 }}>
            No webhooks configured. Add a local HTTP endpoint to react immediately when incoming
            WhatsApp replies or approvals arrive.
          </p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
            {webhooks.map((wh) => (
              <div key={wh.id} className="subcard">
                <div className="subcard-header">
                  <div style={{ minWidth: 0 }}>
                    <div className="meta-row">
                      <strong style={{ color: 'var(--text-primary)', fontSize: 12.5 }}>
                        {wh.name}
                      </strong>
                      {wh.lastStatus !== undefined && (
                        <span
                          className={`badge ${wh.lastStatus >= 200 && wh.lastStatus < 300 ? 'badge-ok' : 'badge-error'}`}
                        >
                          HTTP {wh.lastStatus}
                        </span>
                      )}
                      {wh.lastError && !wh.lastStatus && (
                        <span className="badge badge-error" title={wh.lastError}>
                          Error
                        </span>
                      )}
                    </div>
                    <div
                      className="mono"
                      style={{
                        fontSize: 11,
                        color: 'var(--text-secondary)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        marginTop: 2,
                      }}
                      title={wh.url}
                    >
                      {wh.url}
                    </div>
                    <div className="meta-row" style={{ marginTop: 4 }}>
                      <span>{wh.deliveryCount} deliveries</span>
                      {wh.lastTriggeredAt && (
                        <span>· last {formatTimeAgo(wh.lastTriggeredAt)}</span>
                      )}
                    </div>
                  </div>

                  <div className="card-actions" style={{ flexShrink: 0 }}>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={wh.enabled}
                      className={`toggle ${wh.enabled ? 'on' : ''}`}
                      title={wh.enabled ? 'Disable webhook' : 'Enable webhook'}
                      onClick={() => onToggleWebhook(wh.id, !wh.enabled)}
                    >
                      <span className="toggle-thumb" />
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      title="Delete webhook"
                      onClick={() => onDeleteWebhook(wh.id)}
                    >
                      <Trash2 size={13} style={{ color: 'var(--danger)' }} />
                    </button>
                  </div>
                </div>

                <div className="chip-list">
                  {wh.events.map((ev) => (
                    <span key={ev} className="badge badge-neutral mono">
                      {ev}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
      </>
      )}
    </>
  );
};
