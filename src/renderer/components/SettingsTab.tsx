import React, { useEffect, useState } from 'react';
import {
  Bell,
  Gauge,
  Palette,
  Plus,
  Save,
  ShieldCheck,
  Timer,
  UserCheck,
  X,
} from 'lucide-react';
import type { AppSnapshot, AppThemeId, SafetySettings } from '../../shared/types';
import type { UpdateSafetySettingsInput } from '../../shared/schemas';

const THEME_OPTIONS: Array<{ id: AppThemeId; label: string; swatch: string }> = [
  { id: 'emerald', label: 'Emerald', swatch: '#00a884' },
  { id: 'violet', label: 'Violet', swatch: '#8b5cf6' },
  { id: 'ocean', label: 'Ocean', swatch: '#0ea5e9' },
  { id: 'coral', label: 'Coral', swatch: '#f43f5e' },
  { id: 'amber', label: 'Amber', swatch: '#f59e0b' },
  { id: 'light', label: 'Daylight', swatch: '#e2f2ee' },
];

interface SettingsTabProps {
  snapshot: AppSnapshot;
  saving: boolean;
  onUpdateSettings: (patch: UpdateSafetySettingsInput) => Promise<void>;
}

type BooleanSettingKey =
  | 'requireApprovalForSingleMessages'
  | 'requireApprovalForCampaigns'
  | 'warnOnUnknownContacts'
  | 'blockUnknownContacts'
  | 'desktopNotifications'
  | 'minimizeToTrayOnClose';

export const SettingsTab: React.FC<SettingsTabProps> = ({
  snapshot,
  saving,
  onUpdateSettings,
}) => {
  const { settings, rateLimit } = snapshot;

  const [draft, setDraft] = useState<SafetySettings>(settings);
  const [newTrustedContact, setNewTrustedContact] = useState('');

  useEffect(() => {
    setDraft(settings);
  }, [settings]);

  const isNumericDirty =
    draft.maxMessagesPerHour !== settings.maxMessagesPerHour ||
    draft.maxMessagesPerDay !== settings.maxMessagesPerDay ||
    draft.defaultMinDelayMs !== settings.defaultMinDelayMs ||
    draft.defaultMaxDelayMs !== settings.defaultMaxDelayMs ||
    draft.maxAttachmentSizeMb !== settings.maxAttachmentSizeMb;

  const handleToggle = async (key: BooleanSettingKey) => {
    const nextVal = !draft[key];
    setDraft((prev) => ({ ...prev, [key]: nextVal }));
    const patch: UpdateSafetySettingsInput = { [key]: nextVal };
    await onUpdateSettings(patch);
  };

  const handleSaveNumeric = async () => {
    const minDelay = draft.defaultMinDelayMs;
    const maxDelay = Math.max(minDelay, draft.defaultMaxDelayMs);
    await onUpdateSettings({
      maxMessagesPerHour: draft.maxMessagesPerHour,
      maxMessagesPerDay: Math.max(draft.maxMessagesPerHour, draft.maxMessagesPerDay),
      defaultMinDelayMs: minDelay,
      defaultMaxDelayMs: maxDelay,
      maxAttachmentSizeMb: draft.maxAttachmentSizeMb,
    });
  };

  const handleAddTrustedContact = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newTrustedContact.trim();
    if (!cleaned) return;
    const current = draft.trustedContacts ?? [];
    if (current.includes(cleaned)) {
      setNewTrustedContact('');
      return;
    }
    const nextList = [...current, cleaned];
    setDraft((prev) => ({ ...prev, trustedContacts: nextList }));
    setNewTrustedContact('');
    await onUpdateSettings({ trustedContacts: nextList });
  };

  const handleRemoveTrustedContact = async (contact: string) => {
    const nextList = (draft.trustedContacts ?? []).filter((c) => c !== contact);
    setDraft((prev) => ({ ...prev, trustedContacts: nextList }));
    await onUpdateSettings({ trustedContacts: nextList });
  };

  const hourPct = Math.min(100, (rateLimit.sentLastHour / Math.max(1, rateLimit.maxPerHour)) * 100);
  const dayPct = Math.min(100, (rateLimit.sentLastDay / Math.max(1, rateLimit.maxPerDay)) * 100);
  const trustedList = draft.trustedContacts ?? [];

  const activeTheme: AppThemeId = draft.theme ?? 'emerald';

  const handleSelectTheme = async (theme: AppThemeId) => {
    setDraft((prev) => ({ ...prev, theme }));
    await onUpdateSettings({ theme });
  };

  return (
    <>
      <section className="card">
        <div className="card-header">
          <div>
            <h3 className="card-title">
              <Palette size={14} style={{ color: 'var(--accent-hover)' }} />
              Color Theme
            </h3>
            <p className="card-subtitle">
              Pick a look for your Control Center — saved automatically.
            </p>
          </div>
        </div>

        <div className="theme-grid">
          {THEME_OPTIONS.map((t) => (
            <button
              key={t.id}
              type="button"
              className={`theme-swatch-btn ${activeTheme === t.id ? 'active' : ''}`}
              onClick={() => void handleSelectTheme(t.id)}
            >
              <span className="theme-dot" style={{ backgroundColor: t.swatch }} />
              <span>{t.label}</span>
            </button>
          ))}
        </div>
      </section>

      <section className="card">
        <div className="card-header">
          <div>
            <h3 className="card-title">
              <Gauge size={14} style={{ color: 'var(--accent-hover)' }} />
              Live Rate Budget
            </h3>
            <p className="card-subtitle">
              Automatic protection against accidental agent loops or WhatsApp spam flags.
            </p>
          </div>
        </div>

        <div className="stats-grid">
          <div className="stat-box">
            <div className="stat-label">
              <span>Last Hour</span>
              <span className="stat-num">
                {rateLimit.sentLastHour} / {rateLimit.maxPerHour}
              </span>
            </div>
            <div className="progress-track">
              <div
                className={`progress-seg ${hourPct >= 90 ? 'failed' : hourPct >= 70 ? 'pending' : 'sent'}`}
                style={{ width: `${hourPct}%` }}
              />
            </div>
          </div>

          <div className="stat-box">
            <div className="stat-label">
              <span>Last 24 Hours</span>
              <span className="stat-num">
                {rateLimit.sentLastDay} / {rateLimit.maxPerDay}
              </span>
            </div>
            <div className="progress-track">
              <div
                className={`progress-seg ${dayPct >= 90 ? 'failed' : dayPct >= 70 ? 'pending' : 'sent'}`}
                style={{ width: `${dayPct}%` }}
              />
            </div>
          </div>
        </div>
      </section>

      <section className="card">
        <div className="card-header">
          <div>
            <h3 className="card-title">
              <ShieldCheck size={14} style={{ color: 'var(--accent-hover)' }} />
              Human-in-the-Loop & Contact Guard
            </h3>
          </div>
        </div>

        <div>
          <div className="setting-row">
            <div className="setting-info">
              <span className="setting-label">Require approval for single messages</span>
              <span className="setting-desc">
                Hold individual agent-queued messages in Approvals until you click Approve.
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={draft.requireApprovalForSingleMessages}
              disabled={saving}
              className={`toggle ${draft.requireApprovalForSingleMessages ? 'on' : ''}`}
              onClick={() => handleToggle('requireApprovalForSingleMessages')}
            >
              <span className="toggle-thumb" />
            </button>
          </div>

          <div className="setting-row">
            <div className="setting-info">
              <span className="setting-label">Require approval for bulk campaigns</span>
              <span className="setting-desc">
                Always review recipients and rendered templates before starting bulk sends.
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={draft.requireApprovalForCampaigns}
              disabled={saving}
              className={`toggle ${draft.requireApprovalForCampaigns ? 'on' : ''}`}
              onClick={() => handleToggle('requireApprovalForCampaigns')}
            >
              <span className="toggle-thumb" />
            </button>
          </div>

          <div className="setting-row">
            <div className="setting-info">
              <span className="setting-label">Warn on unknown contacts</span>
              <span className="setting-desc">
                Highlight recipients not found in your saved WhatsApp contacts or chat history.
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={draft.warnOnUnknownContacts}
              disabled={saving}
              className={`toggle ${draft.warnOnUnknownContacts ? 'on' : ''}`}
              onClick={() => handleToggle('warnOnUnknownContacts')}
            >
              <span className="toggle-thumb" />
            </button>
          </div>

          <div className="setting-row">
            <div className="setting-info">
              <span className="setting-label">Block unknown contacts</span>
              <span className="setting-desc">
                Prevent agents from queuing messages to numbers outside your contacts.
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={draft.blockUnknownContacts}
              disabled={saving}
              className={`toggle ${draft.blockUnknownContacts ? 'on' : ''}`}
              onClick={() => handleToggle('blockUnknownContacts')}
            >
              <span className="toggle-thumb" />
            </button>
          </div>
        </div>
      </section>

      <section className="card">
        <div className="card-header">
          <div>
            <h3 className="card-title">
              <UserCheck size={14} style={{ color: 'var(--accent-hover)' }} />
              Trusted Contacts Allowlist ({trustedList.length})
            </h3>
            <p className="card-subtitle">
              Phone numbers or chat IDs that <span className="mono">trusted_auto_send</span> agents
              may message without manual click-to-approve.
            </p>
          </div>
        </div>

        <form className="form-row" onSubmit={handleAddTrustedContact}>
          <input
            type="text"
            className="field-input mono"
            placeholder="+447700900111 or 447700900111@c.us"
            value={newTrustedContact}
            onChange={(e) => setNewTrustedContact(e.target.value)}
            disabled={saving}
          />
          <button
            type="submit"
            className="btn btn-primary btn-sm"
            style={{ flex: '0 0 auto' }}
            disabled={saving || !newTrustedContact.trim()}
          >
            <Plus size={13} />
            Add
          </button>
        </form>

        {trustedList.length === 0 ? (
          <p className="card-subtitle" style={{ margin: 0 }}>
            No trusted contacts allowlisted yet — all agents require approval by default.
          </p>
        ) : (
          <div className="chip-list">
            {trustedList.map((contact) => (
              <span key={contact} className="chip mono">
                {contact}
                <button
                  type="button"
                  className="chip-remove"
                  title="Remove from allowlist"
                  disabled={saving}
                  onClick={() => handleRemoveTrustedContact(contact)}
                >
                  <X size={12} />
                </button>
              </span>
            ))}
          </div>
        )}
      </section>

      <section className="card">
        <div className="card-header">
          <div>
            <h3 className="card-title">
              <Bell size={14} style={{ color: 'var(--info)' }} />
              Desktop Notifications & System Tray
            </h3>
          </div>
        </div>

        <div>
          <div className="setting-row">
            <div className="setting-info">
              <span className="setting-label">Desktop notifications</span>
              <span className="setting-desc">
                Show a native OS notification when an AI agent queues a new message for approval.
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={draft.desktopNotifications}
              disabled={saving}
              className={`toggle ${draft.desktopNotifications ? 'on' : ''}`}
              onClick={() => handleToggle('desktopNotifications')}
            >
              <span className="toggle-thumb" />
            </button>
          </div>

          <div className="setting-row">
            <div className="setting-info">
              <span className="setting-label">Minimize to tray on close</span>
              <span className="setting-desc">
                Keep WhatsAgent & the local AI Gateway alive in the system tray when closing the
                window.
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={draft.minimizeToTrayOnClose}
              disabled={saving}
              className={`toggle ${draft.minimizeToTrayOnClose ? 'on' : ''}`}
              onClick={() => handleToggle('minimizeToTrayOnClose')}
            >
              <span className="toggle-thumb" />
            </button>
          </div>
        </div>
      </section>

      <section className="card">
        <div className="card-header">
          <div>
            <h3 className="card-title">
              <Timer size={14} style={{ color: 'var(--info)' }} />
              Rate Caps, Attachments & Campaign Pacing
            </h3>
            <p className="card-subtitle">
              Randomized delays between bulk messages mimic natural human pacing.
            </p>
          </div>
        </div>

        <div>
          <div className="slider-group">
            <div className="slider-header">
              <span className="setting-label">Max messages per hour</span>
              <span className="slider-value">{draft.maxMessagesPerHour} / hr</span>
            </div>
            <input
              type="range"
              className="range-slider"
              min={5}
              max={200}
              step={5}
              value={draft.maxMessagesPerHour}
              onChange={(e) => {
                const val = Number(e.target.value);
                setDraft((prev) => ({
                  ...prev,
                  maxMessagesPerHour: val,
                  maxMessagesPerDay: Math.max(prev.maxMessagesPerDay, val),
                }));
              }}
            />
          </div>

          <div className="slider-group">
            <div className="slider-header">
              <span className="setting-label">Max messages per day</span>
              <span className="slider-value">{draft.maxMessagesPerDay} / day</span>
            </div>
            <input
              type="range"
              className="range-slider"
              min={10}
              max={1000}
              step={10}
              value={draft.maxMessagesPerDay}
              onChange={(e) =>
                setDraft((prev) => ({ ...prev, maxMessagesPerDay: Number(e.target.value) }))
              }
            />
          </div>

          <div className="slider-group">
            <div className="slider-header">
              <span className="setting-label">Max attachment size</span>
              <span className="slider-value">{draft.maxAttachmentSizeMb} MB</span>
            </div>
            <input
              type="range"
              className="range-slider"
              min={1}
              max={64}
              step={1}
              value={draft.maxAttachmentSizeMb}
              onChange={(e) =>
                setDraft((prev) => ({ ...prev, maxAttachmentSizeMb: Number(e.target.value) }))
              }
            />
          </div>

          <div className="slider-group">
            <div className="slider-header">
              <span className="setting-label">Minimum campaign delay</span>
              <span className="slider-value">
                {(draft.defaultMinDelayMs / 1000).toFixed(1)}s
              </span>
            </div>
            <input
              type="range"
              className="range-slider"
              min={1000}
              max={30000}
              step={500}
              value={draft.defaultMinDelayMs}
              onChange={(e) => {
                const val = Number(e.target.value);
                setDraft((prev) => ({
                  ...prev,
                  defaultMinDelayMs: val,
                  defaultMaxDelayMs: Math.max(prev.defaultMaxDelayMs, val),
                }));
              }}
            />
          </div>

          <div className="slider-group">
            <div className="slider-header">
              <span className="setting-label">Maximum campaign delay</span>
              <span className="slider-value">
                {(draft.defaultMaxDelayMs / 1000).toFixed(1)}s
              </span>
            </div>
            <input
              type="range"
              className="range-slider"
              min={1000}
              max={60000}
              step={500}
              value={draft.defaultMaxDelayMs}
              onChange={(e) => {
                const val = Number(e.target.value);
                setDraft((prev) => ({
                  ...prev,
                  defaultMaxDelayMs: Math.max(prev.defaultMinDelayMs, val),
                }));
              }}
            />
          </div>
        </div>

        {isNumericDirty && (
          <div className="card-footer" style={{ justifyContent: 'flex-end', paddingTop: 4 }}>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={saving}
              onClick={() => setDraft(settings)}
            >
              Reset
            </button>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={saving}
              onClick={handleSaveNumeric}
            >
              <Save size={13} />
              {saving ? 'Saving…' : 'Save Limits & Pacing'}
            </button>
          </div>
        )}
      </section>
    </>
  );
};
