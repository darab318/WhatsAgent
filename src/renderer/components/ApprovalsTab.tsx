import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  Check,
  CheckCheck,
  Edit3,
  ExternalLink,
  Inbox,
  MessageSquarePlus,
  Send,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import type { AppSnapshot, ApprovalItem } from '../../shared/types';
import {
  formatScheduledDateTime,
  formatTimeAgo,
  isoToLocalDateTimeInput,
  localDateTimeInputToIso,
} from '../types';
import { AttachmentChips } from './AttachmentChips';

type ApprovalFilter = 'pending' | 'scheduled' | 'all' | 'sent' | 'closed';

interface ApprovalsTabProps {
  snapshot: AppSnapshot;
  busyIds: Set<string>;
  busyBulk: boolean;
  busyDemo: boolean;
  busySimulate: boolean;
  onApprove: (id: string) => Promise<void>;
  onReject: (id: string) => Promise<void>;
  onEdit: (id: string, message: string, scheduledFor?: string | null) => Promise<void>;
  onApproveAll: () => Promise<void>;
  onOpenChat: (chatId: string) => Promise<void>;
  onTriggerDemo: () => Promise<void>;
  onQuickSimulateReply: () => Promise<void>;
  onGoConnect: () => void;
}

export const ApprovalsTab: React.FC<ApprovalsTabProps> = ({
  snapshot,
  busyIds,
  busyBulk,
  busyDemo,
  busySimulate,
  onApprove,
  onReject,
  onEdit,
  onApproveAll,
  onOpenChat,
  onTriggerDemo,
  onQuickSimulateReply,
  onGoConnect,
}) => {
  const [filter, setFilter] = useState<ApprovalFilter>('pending');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftMessage, setDraftMessage] = useState('');
  const [draftSchedule, setDraftSchedule] = useState('');

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && editingId) {
        setEditingId(null);
        setDraftMessage('');
        setDraftSchedule('');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [editingId]);

  const pendingItems = useMemo(
    () => snapshot.approvals.filter((a) => a.status === 'pending'),
    [snapshot.approvals],
  );

  const scheduledItems = useMemo(
    () => snapshot.approvals.filter((a) => a.status === 'scheduled'),
    [snapshot.approvals],
  );

  const filteredItems = useMemo(() => {
    return snapshot.approvals.filter((item) => {
      if (filter === 'pending') {
        return item.status === 'pending' || item.status === 'sending';
      }
      if (filter === 'scheduled') {
        return item.status === 'scheduled' || Boolean(item.scheduledFor && item.status === 'pending');
      }
      if (filter === 'sent') return item.status === 'sent';
      if (filter === 'closed') return item.status === 'rejected' || item.status === 'failed';
      return true;
    });
  }, [snapshot.approvals, filter]);

  const startEdit = (item: ApprovalItem) => {
    setEditingId(item.id);
    setDraftMessage(item.message);
    setDraftSchedule(isoToLocalDateTimeInput(item.scheduledFor));
  };

  const cancelEdit = () => {
    setEditingId(null);
    setDraftMessage('');
    setDraftSchedule('');
  };

  const saveEdit = async (item: ApprovalItem) => {
    const trimmed = draftMessage.trim();
    if (!trimmed) return;
    const nextScheduleIso = draftSchedule.trim()
      ? localDateTimeInputToIso(draftSchedule)
      : item.scheduledFor
        ? null
        : undefined;
    await onEdit(item.id, trimmed, nextScheduleIso);
    setEditingId(null);
    setDraftMessage('');
    setDraftSchedule('');
  };

  const isDemo = snapshot.bridge.mode === 'demo';

  return (
    <>
      <div className="toolbar">
        <div className="filter-pills">
          <button
            type="button"
            className={`filter-pill ${filter === 'pending' ? 'active' : ''}`}
            onClick={() => setFilter('pending')}
          >
            Pending ({pendingItems.length})
          </button>
          <button
            type="button"
            className={`filter-pill ${filter === 'scheduled' ? 'active' : ''}`}
            onClick={() => setFilter('scheduled')}
          >
            Scheduled ({scheduledItems.length})
          </button>
          <button
            type="button"
            className={`filter-pill ${filter === 'all' ? 'active' : ''}`}
            onClick={() => setFilter('all')}
          >
            All ({snapshot.approvals.length})
          </button>
          <button
            type="button"
            className={`filter-pill ${filter === 'sent' ? 'active' : ''}`}
            onClick={() => setFilter('sent')}
          >
            Sent
          </button>
          <button
            type="button"
            className={`filter-pill ${filter === 'closed' ? 'active' : ''}`}
            onClick={() => setFilter('closed')}
          >
            Closed
          </button>
        </div>

        <div className="card-actions" style={{ flexWrap: 'wrap' }}>
          {pendingItems.length > 0 && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={busyBulk}
              onClick={onApproveAll}
            >
              <CheckCheck size={13} />
              {busyBulk ? 'Approving…' : `Approve All (${pendingItems.length})`}
            </button>
          )}
        </div>
      </div>

      <div className="meta-row" style={{ justifyContent: 'space-between', padding: '0 2px' }}>
        <span>
          Rate budget:{' '}
          <strong className="mono" style={{ color: 'var(--text-primary)' }}>
            {snapshot.rateLimit.sentLastHour}/{snapshot.rateLimit.maxPerHour}
          </strong>{' '}
          /hr ·{' '}
          <strong className="mono" style={{ color: 'var(--text-primary)' }}>
            {snapshot.rateLimit.sentLastDay}/{snapshot.rateLimit.maxPerDay}
          </strong>{' '}
          /day
        </span>
        <span>
          HITL:{' '}
          <strong
            style={{
              color: snapshot.settings.requireApprovalForSingleMessages
                ? 'var(--accent-hover)'
                : 'var(--warn)',
            }}
          >
            {snapshot.settings.requireApprovalForSingleMessages ? 'Required' : 'Auto-send'}
          </strong>
        </span>
      </div>

      {filteredItems.length === 0 ? (
        <div className="empty-state">
          <div className="empty-icon">
            <Inbox size={20} />
          </div>
          <p className="empty-title">
            {filter === 'pending'
              ? 'No messages awaiting approval'
              : filter === 'scheduled'
                ? 'No scheduled messages queued'
                : 'No matching approval items'}
          </p>
          <p className="empty-desc">
            When Claude, Cursor, Gemini CLI, or any AI agent queues a WhatsApp message or attachment,
            it appears here for your review before sending.
          </p>
          <div className="card-actions" style={{ marginTop: 4 }}>
            <button type="button" className="btn btn-secondary" onClick={onGoConnect}>
              Connect an AI Agent
            </button>
          </div>
        </div>
      ) : (
        filteredItems.map((item) => {
          const isBusy = busyIds.has(item.id);
          const isEditing = editingId === item.id;
          const canEdit = item.status === 'pending' || item.status === 'scheduled';
          const hasWarnings = !item.isKnownContact || item.warnings.length > 0;

          return (
            <article
              key={item.id}
              className={`card ${
                item.status === 'pending' || item.status === 'scheduled'
                  ? hasWarnings
                    ? 'warning-border'
                    : 'highlight'
                  : ''
              }`}
            >
              <div className="card-header">
                <div style={{ minWidth: 0 }}>
                  <h3 className="card-title">
                    <span
                      style={{
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {item.recipientName}
                    </span>
                    {item.type === 'campaign_message' && (
                      <span className="badge badge-neutral">Campaign</span>
                    )}
                  </h3>
                  <div className="meta-row" style={{ marginTop: 3 }}>
                    {item.recipientPhone && <span className="mono">{item.recipientPhone}</span>}
                    <span className="badge badge-agent">{item.agentName}</span>
                    <span>{formatTimeAgo(item.createdAt)}</span>
                  </div>
                </div>

                <div className="card-actions">
                  <span className={`badge badge-${item.status}`}>{item.status}</span>
                  <button
                    type="button"
                    className="icon-btn"
                    title="Open chat in WhatsApp"
                    onClick={() => onOpenChat(item.recipientId)}
                  >
                    <ExternalLink size={13} />
                  </button>
                </div>
              </div>

              {item.scheduledFor && !isEditing && (
                <div>
                  <span className="schedule-pill">
                    <CalendarClock size={12.5} />
                    Scheduled for {formatScheduledDateTime(item.scheduledFor)}
                  </span>
                </div>
              )}

              {!item.isKnownContact && (
                <div className="callout warn">
                  <ShieldAlert size={15} className="callout-icon" />
                  <span>
                    <strong>Unknown contact:</strong> Not in your saved contacts or recent chats.
                    Verify recipient before sending.
                  </span>
                </div>
              )}

              {item.warnings.length > 0 && (
                <div className="callout warn">
                  <AlertTriangle size={15} className="callout-icon" />
                  <span>{item.warnings.join(' · ')}</span>
                </div>
              )}

              {isEditing ? (
                <div className="form-stack">
                  <textarea
                    className="message-textarea"
                    value={draftMessage}
                    onChange={(e) => setDraftMessage(e.target.value)}
                    disabled={isBusy}
                    autoFocus
                  />
                  <div className="form-field">
                    <label className="form-label">
                      <span>Scheduled Send Time (optional)</span>
                      {draftSchedule && (
                        <button
                          type="button"
                          className="btn btn-ghost btn-xs"
                          onClick={() => setDraftSchedule('')}
                        >
                          Clear schedule (send immediately on approve)
                        </button>
                      )}
                    </label>
                    <input
                      type="datetime-local"
                      className="field-input"
                      value={draftSchedule}
                      onChange={(e) => setDraftSchedule(e.target.value)}
                      disabled={isBusy}
                    />
                  </div>
                  <div className="card-actions" style={{ justifyContent: 'flex-end' }}>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={cancelEdit}
                      disabled={isBusy}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => saveEdit(item)}
                      disabled={isBusy || draftMessage.trim().length === 0}
                    >
                      <Check size={13} />
                      Save Changes
                    </button>
                  </div>
                </div>
              ) : (
                <div className="message-box">{item.message}</div>
              )}

              <AttachmentChips attachments={item.attachments} />

              {item.error && (
                <div className="callout danger">
                  <AlertTriangle size={15} className="callout-icon" />
                  <span>{item.error}</span>
                </div>
              )}

              {canEdit && !isEditing && (
                <div className="card-footer">
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    disabled={isBusy}
                    onClick={() => startEdit(item)}
                  >
                    <Edit3 size={13} />
                    Edit
                  </button>

                  <div className="card-actions">
                    <button
                      type="button"
                      className="btn btn-danger-soft btn-sm"
                      disabled={isBusy}
                      onClick={() => onReject(item.id)}
                    >
                      <X size={13} />
                      {item.status === 'scheduled' ? 'Cancel' : 'Reject'}
                    </button>
                    {item.status === 'pending' && (
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={isBusy}
                        onClick={() => onApprove(item.id)}
                      >
                        <Send size={12} />
                        {isBusy
                          ? 'Sending…'
                          : item.scheduledFor
                            ? 'Approve & Schedule'
                            : 'Approve & Send'}
                      </button>
                    )}
                  </div>
                </div>
              )}

              {item.status === 'sent' && item.sentAt && (
                <div className="meta-row" style={{ justifyContent: 'space-between' }}>
                  <span>Sent {formatTimeAgo(item.sentAt)}</span>
                  {item.whatsappMessageId && (
                    <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                      id: {item.whatsappMessageId.slice(0, 18)}
                    </span>
                  )}
                </div>
              )}
            </article>
          );
        })
      )}
    </>
  );
};
