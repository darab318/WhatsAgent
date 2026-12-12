import React, { useEffect, useMemo, useState } from 'react';
import {
  CalendarClock,
  ChevronDown,
  ChevronUp,
  Clock,
  Megaphone,
  Paperclip,
  Pause,
  Play,
  Plus,
  ShieldAlert,
  Sparkles,
  Square,
  Upload,
  Users,
  X,
} from 'lucide-react';
import type { AppSnapshot, Campaign, MessageAttachment } from '../../shared/types';
import type { CreateCampaignInput } from '../../shared/schemas';
import {
  formatMsRange,
  formatScheduledDateTime,
  formatTimeAgo,
  localDateTimeInputToIso,
} from '../types';
import { AttachmentChips } from './AttachmentChips';

interface CampaignsTabProps {
  snapshot: AppSnapshot;
  busyIds: Set<string>;
  busyDemo: boolean;
  onApproveCampaign: (id: string) => Promise<void>;
  onPauseCampaign: (id: string) => Promise<void>;
  onResumeCampaign: (id: string) => Promise<void>;
  onCancelCampaign: (id: string) => Promise<void>;
  onCreateManualCampaign: (input: CreateCampaignInput) => Promise<void>;
  onPickAttachment: () => Promise<MessageAttachment | null>;
  onTriggerDemo: () => Promise<void>;
}

const STATUS_LABEL: Record<Campaign['status'], string> = {
  pending_approval: 'Awaiting Approval',
  scheduled: 'Scheduled',
  running: 'Running',
  paused: 'Paused',
  completed: 'Completed',
  cancelled: 'Cancelled',
  failed: 'Failed',
};

function parseCsvRecipients(raw: string): CreateCampaignInput['recipients'] {
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return [];

  const splitRow = (line: string): string[] =>
    line.split(',').map((cell) => cell.trim().replace(/^"(.*)"$/, '$1'));

  const firstCells = splitRow(lines[0]);
  const lowerFirst = firstCells.map((c) => c.toLowerCase());
  const looksLikeHeader =
    lowerFirst.some((c) => c === 'name' || c === 'parent' || c === 'recipient') &&
    lowerFirst.some((c) => c.includes('phone') || c.includes('number') || c.includes('whatsapp'));

  let headers: string[] = ['name', 'phone', 'student'];
  let startIndex = 0;

  if (looksLikeHeader) {
    headers = lowerFirst;
    startIndex = 1;
  }

  const nameIdx = Math.max(
    0,
    headers.findIndex((h) => h === 'name' || h === 'parent' || h === 'recipient'),
  );
  const phoneIdx = headers.findIndex(
    (h) => h.includes('phone') || h.includes('number') || h.includes('whatsapp') || h === 'tel',
  );
  const resolvedPhoneIdx = phoneIdx >= 0 ? phoneIdx : 1;

  const recipients: CreateCampaignInput['recipients'] = [];
  for (let i = startIndex; i < lines.length; i++) {
    const cells = splitRow(lines[i]);
    const name = cells[nameIdx]?.trim() || '';
    const phone = cells[resolvedPhoneIdx]?.trim() || '';
    if (!name || !phone || phone.length < 3) continue;

    const variables: Record<string, string> = {};
    for (let c = 0; c < cells.length; c++) {
      if (c === nameIdx || c === resolvedPhoneIdx) continue;
      const key = headers[c] || `col${c + 1}`;
      if (cells[c]) {
        variables[key] = cells[c];
      }
    }

    recipients.push({
      name,
      phoneNumber: phone,
      variables,
    });
  }

  return recipients;
}

const SAMPLE_CSV = `Name,Phone,Student
Sarah Jenkins,+447700900111,Leo
David Chen,+447700900222,Maya
Priya Patel,+447700900333,Aarav`;

export const CampaignsTab: React.FC<CampaignsTabProps> = ({
  snapshot,
  busyIds,
  busyDemo,
  onApproveCampaign,
  onPauseCampaign,
  onResumeCampaign,
  onCancelCampaign,
  onCreateManualCampaign,
  onPickAttachment,
  onTriggerDemo,
}) => {
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => {
    const initial = new Set<string>();
    const firstActive = snapshot.campaigns.find(
      (c) =>
        c.status === 'pending_approval' ||
        c.status === 'scheduled' ||
        c.status === 'running' ||
        c.status === 'paused',
    );
    if (firstActive) initial.add(firstActive.id);
    return initial;
  });

  const [builderOpen, setBuilderOpen] = useState(false);
  const [campaignName, setCampaignName] = useState('');
  const [selectedTemplateId, setSelectedTemplateId] = useState('');
  const [templateBody, setTemplateBody] = useState(
    'Hi {{name}}! Quick update regarding {{student}}: ',
  );
  const [csvText, setCsvText] = useState('');
  const [scheduledLocal, setScheduledLocal] = useState('');
  const [attachments, setAttachments] = useState<MessageAttachment[]>([]);
  const [submittingBuilder, setSubmittingBuilder] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && builderOpen) {
        setBuilderOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [builderOpen]);

  const parsedRecipients = useMemo(() => parseCsvRecipients(csvText), [csvText]);

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleSelectTemplate = (templateId: string) => {
    setSelectedTemplateId(templateId);
    const tpl = snapshot.templates.find((t) => t.id === templateId);
    if (tpl) {
      setTemplateBody(tpl.body);
      if (!campaignName.trim()) {
        setCampaignName(tpl.name);
      }
    }
  };

  const handleAddAttachment = async () => {
    if (attachments.length >= 5) return;
    const picked = await onPickAttachment();
    if (picked) {
      setAttachments((prev) => [...prev, picked]);
    }
  };

  const handleSubmitBuilder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!campaignName.trim() || !templateBody.trim() || parsedRecipients.length === 0) return;

    setSubmittingBuilder(true);
    try {
      const scheduledFor = localDateTimeInputToIso(scheduledLocal);
      await onCreateManualCampaign({
        name: campaignName.trim(),
        template: templateBody.trim(),
        recipients: parsedRecipients,
        attachments:
          attachments.length > 0
            ? attachments.map((a) => ({
                filePath: a.filePath,
                filename: a.filename,
                mimeType: a.mimeType,
                caption: a.caption,
              }))
            : undefined,
        scheduledFor,
        agentName: 'control-center',
      });
      setCampaignName('');
      setSelectedTemplateId('');
      setCsvText('');
      setScheduledLocal('');
      setAttachments([]);
      setBuilderOpen(false);
    } finally {
      setSubmittingBuilder(false);
    }
  };

  const isDemo = snapshot.bridge.mode === 'demo';

  return (
    <>
      <div className="toolbar">
        <div className="meta-row">
          <strong style={{ color: 'var(--text-primary)', fontSize: 12.5 }}>
            Bulk Campaigns ({snapshot.campaigns.length})
          </strong>
        </div>

        <div className="card-actions">
          <button
            type="button"
            className={`btn btn-sm ${builderOpen ? 'btn-secondary' : 'btn-primary'}`}
            onClick={() => setBuilderOpen((v) => !v)}
          >
            {builderOpen ? <X size={13} /> : <Plus size={13} />}
            {builderOpen ? 'Close Builder' : 'New / CSV Import'}
          </button>
        </div>
      </div>

      {builderOpen && (
        <form className="card highlight form-stack" onSubmit={handleSubmitBuilder}>
          <div className="card-header">
            <div>
              <h3 className="card-title">
                <Upload size={14} style={{ color: 'var(--accent-hover)' }} />
                Quick Campaign & CSV Importer
              </h3>
              <p className="card-subtitle">
                Paste CSV rows, pick a template, attach files, or schedule delivery.
              </p>
            </div>
          </div>

          <div className="form-field">
            <label className="form-label">Campaign Name</label>
            <input
              type="text"
              className="field-input"
              placeholder="e.g. Saturday Ice Skating Parents"
              value={campaignName}
              onChange={(e) => setCampaignName(e.target.value)}
              required
            />
          </div>

          {snapshot.templates.length > 0 && (
            <div className="form-field">
              <label className="form-label">Load Saved Template (optional)</label>
              <select
                className="field-select"
                value={selectedTemplateId}
                onChange={(e) => handleSelectTemplate(e.target.value)}
              >
                <option value="">— Write custom template —</option>
                {snapshot.templates.map((tpl) => (
                  <option key={tpl.id} value={tpl.id}>
                    {tpl.name}
                    {tpl.variables.length > 0 ? ` (${tpl.variables.join(', ')})` : ''}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="form-field">
            <label className="form-label">
              <span>Message Template</span>
              <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                Use {'{{name}}'}, {'{{student}}'}, etc.
              </span>
            </label>
            <textarea
              className="field-textarea"
              value={templateBody}
              onChange={(e) => setTemplateBody(e.target.value)}
              required
            />
          </div>

          <div className="form-field">
            <label className="form-label">
              <span>
                Recipients CSV ({parsedRecipients.length} parsed)
              </span>
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                onClick={() => setCsvText(SAMPLE_CSV)}
              >
                Insert example CSV
              </button>
            </label>
            <textarea
              className="field-textarea mono"
              style={{ fontSize: 11.2 }}
              placeholder={'Name,Phone,Student\nSarah Jenkins,+447700900111,Leo'}
              value={csvText}
              onChange={(e) => setCsvText(e.target.value)}
              required
            />
          </div>

          <div className="form-field">
            <label className="form-label">
              <span>Attachments ({attachments.length}/5)</span>
              <button
                type="button"
                className="btn btn-secondary btn-xs"
                disabled={attachments.length >= 5}
                onClick={handleAddAttachment}
              >
                <Paperclip size={11} />
                Attach File
              </button>
            </label>
            <AttachmentChips
              attachments={attachments}
              onRemove={(idx) => setAttachments((prev) => prev.filter((_, i) => i !== idx))}
            />
          </div>

          <div className="form-field">
            <label className="form-label">
              <span>Schedule Delivery (optional)</span>
              {scheduledLocal && (
                <button
                  type="button"
                  className="btn btn-ghost btn-xs"
                  onClick={() => setScheduledLocal('')}
                >
                  Clear
                </button>
              )}
            </label>
            <input
              type="datetime-local"
              className="field-input"
              value={scheduledLocal}
              onChange={(e) => setScheduledLocal(e.target.value)}
            />
          </div>

          <div className="card-footer" style={{ justifyContent: 'flex-end' }}>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setBuilderOpen(false)}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="btn btn-primary btn-sm"
              disabled={
                submittingBuilder ||
                !campaignName.trim() ||
                !templateBody.trim() ||
                parsedRecipients.length === 0
              }
            >
              <Play size={12} />
              {submittingBuilder
                ? 'Queuing…'
                : `Queue Campaign (${parsedRecipients.length})`}
            </button>
          </div>
        </form>
      )}

      {snapshot.campaigns.length === 0 ? (
        <div className="empty-state">
          <div className="empty-icon">
            <Megaphone size={20} />
          </div>
          <p className="empty-title">No campaigns created yet</p>
          <p className="empty-desc">
            Create a campaign directly via CSV Import above, or ask your AI agent to draft a
            personalized bulk WhatsApp campaign with safe pacing jitter.
          </p>
          {isDemo && (
            <button
              type="button"
              className="btn btn-primary"
              disabled={busyDemo}
              onClick={onTriggerDemo}
            >
              <Sparkles size={14} />
              Run "Ice Skating Trip" Demo Campaign
            </button>
          )}
        </div>
      ) : (
        snapshot.campaigns.map((campaign) => {
          const isBusy = busyIds.has(campaign.id);
          const isExpanded = expandedIds.has(campaign.id);
          const total = Math.max(1, campaign.stats.total);
          const sentPct = (campaign.stats.sent / total) * 100;
          const scheduledPct = ((campaign.stats.scheduled ?? 0) / total) * 100;
          const failedPct = (campaign.stats.failed / total) * 100;
          const rejectedPct = (campaign.stats.rejected / total) * 100;
          const approvedPct = (campaign.stats.approved / total) * 100;

          const unknownCount = campaign.recipients.filter((r) => !r.isKnownContact).length;

          return (
            <article
              key={campaign.id}
              className={`card ${
                campaign.status === 'pending_approval' ||
                campaign.status === 'scheduled' ||
                campaign.status === 'running'
                  ? 'highlight'
                  : ''
              }`}
            >
              <div className="card-header">
                <div style={{ minWidth: 0 }}>
                  <h3 className="card-title">{campaign.name}</h3>
                  <div className="meta-row" style={{ marginTop: 4 }}>
                    <span className="badge badge-agent">{campaign.agentName}</span>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                      <Users size={11} />
                      {campaign.stats.total} recipients
                    </span>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                      <Clock size={11} />
                      {formatMsRange(campaign.minDelayMs, campaign.maxDelayMs)} jitter
                    </span>
                    <span>{formatTimeAgo(campaign.createdAt)}</span>
                  </div>
                </div>
                <span className={`badge badge-${campaign.status}`}>
                  {STATUS_LABEL[campaign.status]}
                </span>
              </div>

              {campaign.scheduledFor && (
                <div>
                  <span className="schedule-pill">
                    <CalendarClock size={12.5} />
                    Scheduled for {formatScheduledDateTime(campaign.scheduledFor)}
                  </span>
                </div>
              )}

              <AttachmentChips attachments={campaign.attachments} />

              {unknownCount > 0 && campaign.status === 'pending_approval' && (
                <div className="callout warn">
                  <ShieldAlert size={15} className="callout-icon" />
                  <span>
                    {unknownCount} recipient{unknownCount > 1 ? 's are' : ' is'} not in your saved
                    contacts. Expand the list below to review before starting.
                  </span>
                </div>
              )}

              <div>
                <div
                  className="meta-row"
                  style={{ justifyContent: 'space-between', marginBottom: 5 }}
                >
                  <span>
                    Progress:{' '}
                    <strong className="mono" style={{ color: 'var(--accent-hover)' }}>
                      {campaign.stats.sent}/{campaign.stats.total}
                    </strong>{' '}
                    sent
                  </span>
                  <span>
                    {(campaign.stats.scheduled ?? 0) > 0 && (
                      <span style={{ color: '#d8b4fe', marginRight: 8 }}>
                        {campaign.stats.scheduled} scheduled
                      </span>
                    )}
                    {campaign.stats.failed > 0 && (
                      <span style={{ color: 'var(--danger)', marginRight: 8 }}>
                        {campaign.stats.failed} failed
                      </span>
                    )}
                    {campaign.stats.pending > 0 && (
                      <span>{campaign.stats.pending} pending</span>
                    )}
                  </span>
                </div>

                <div className="progress-track">
                  <div className="progress-seg sent" style={{ width: `${sentPct}%` }} />
                  <div className="progress-seg info" style={{ width: `${approvedPct}%` }} />
                  <div className="progress-seg scheduled" style={{ width: `${scheduledPct}%` }} />
                  <div className="progress-seg failed" style={{ width: `${failedPct}%` }} />
                  <div className="progress-seg rejected" style={{ width: `${rejectedPct}%` }} />
                </div>
              </div>

              <div className="card-footer">
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => toggleExpand(campaign.id)}
                >
                  {isExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                  {isExpanded
                    ? 'Hide recipients'
                    : `Inspect recipients (${campaign.recipients.length})`}
                </button>

                <div className="card-actions">
                  {campaign.status === 'pending_approval' && (
                    <>
                      <button
                        type="button"
                        className="btn btn-danger-soft btn-sm"
                        disabled={isBusy}
                        onClick={() => onCancelCampaign(campaign.id)}
                      >
                        <Square size={12} />
                        Cancel
                      </button>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={isBusy}
                        onClick={() => onApproveCampaign(campaign.id)}
                      >
                        <Play size={12} />
                        {isBusy
                          ? 'Starting…'
                          : campaign.scheduledFor
                            ? 'Approve & Schedule'
                            : 'Approve & Start'}
                      </button>
                    </>
                  )}

                  {campaign.status === 'scheduled' && (
                    <button
                      type="button"
                      className="btn btn-danger-soft btn-sm"
                      disabled={isBusy}
                      onClick={() => onCancelCampaign(campaign.id)}
                    >
                      <Square size={12} />
                      Cancel Scheduled
                    </button>
                  )}

                  {campaign.status === 'running' && (
                    <>
                      <button
                        type="button"
                        className="btn btn-warn-soft btn-sm"
                        disabled={isBusy}
                        onClick={() => onPauseCampaign(campaign.id)}
                      >
                        <Pause size={12} />
                        Pause
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger-soft btn-sm"
                        disabled={isBusy}
                        onClick={() => onCancelCampaign(campaign.id)}
                      >
                        <Square size={12} />
                        Cancel
                      </button>
                    </>
                  )}

                  {campaign.status === 'paused' && (
                    <>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={isBusy}
                        onClick={() => onResumeCampaign(campaign.id)}
                      >
                        <Play size={12} />
                        Resume
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger-soft btn-sm"
                        disabled={isBusy}
                        onClick={() => onCancelCampaign(campaign.id)}
                      >
                        <Square size={12} />
                        Cancel
                      </button>
                    </>
                  )}
                </div>
              </div>

              {isExpanded && (
                <div className="recipient-list">
                  {campaign.recipients.map((rec) => (
                    <div key={rec.id} className="recipient-row">
                      <div className="recipient-top">
                        <div className="meta-row">
                          <span className="recipient-name">{rec.name}</span>
                          {rec.phoneNumber && (
                            <span className="mono" style={{ fontSize: 10.5 }}>
                              {rec.phoneNumber}
                            </span>
                          )}
                          {!rec.isKnownContact && (
                            <span className="badge badge-warning">Unknown</span>
                          )}
                        </div>
                        <span className={`badge badge-${rec.status}`}>{rec.status}</span>
                      </div>
                      <div className="recipient-preview">{rec.renderedMessage}</div>
                      {rec.error && (
                        <div style={{ fontSize: 11, color: 'var(--danger)' }}>
                          Error: {rec.error}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </article>
          );
        })
      )}
    </>
  );
};
