import React, { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  ExternalLink,
  FileText,
  Inbox,
  MessageSquarePlus,
  Plus,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import type { AppSnapshot } from '../../shared/types';
import type { CreateTemplateInput, SimulateIncomingInput } from '../../shared/schemas';
import { formatClock, formatTimeAgo } from '../types';

interface TemplatesAndInboxTabProps {
  snapshot: AppSnapshot;
  onSimulateIncoming: (input: SimulateIncomingInput) => Promise<void>;
  onCreateTemplate: (input: CreateTemplateInput) => Promise<void>;
  onDeleteTemplate: (id: string) => Promise<void>;
  onOpenChat: (chatId: string) => Promise<void>;
  onCopy: (text: string, label: string) => Promise<void>;
}

type SubView = 'incoming' | 'templates';

const DEMO_SENDERS = [
  { label: 'Sarah Jenkins (Leo mum)', value: '+447700900111' },
  { label: 'David Chen (Maya dad)', value: '+447700900222' },
  { label: 'Priya Patel (Aarav mum)', value: '+447700900333' },
  { label: 'Marcus Okonkwo (Toby dad)', value: '+447700900444' },
  { label: 'Hannah Al-Mansoor (Zayd mum)', value: '+447700900555' },
];

export const TemplatesAndInboxTab: React.FC<TemplatesAndInboxTabProps> = ({
  snapshot,
  onSimulateIncoming,
  onCreateTemplate,
  onDeleteTemplate,
  onOpenChat,
  onCopy,
}) => {
  const [subView, setSubView] = useState<SubView>('incoming');
  const [simSender, setSimSender] = useState(DEMO_SENDERS[0].value);
  const [simBody, setSimBody] = useState(
    'Thanks! Leo is all set for 9:15 AM — can we drop off his helmet at the gate too?',
  );
  const [busySim, setBusySim] = useState(false);

  const [showNewTemplate, setShowNewTemplate] = useState(false);
  const [tplName, setTplName] = useState('');
  const [tplDesc, setTplDesc] = useState('');
  const [tplBody, setTplBody] = useState('');
  const [busyTpl, setBusyTpl] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && showNewTemplate) {
        setShowNewTemplate(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showNewTemplate]);

  const isDemo = snapshot.bridge.mode === 'demo';

  const handleSimulate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!simSender.trim() || !simBody.trim()) return;
    setBusySim(true);
    try {
      await onSimulateIncoming({ sender: simSender.trim(), body: simBody.trim() });
      setSimBody('');
    } finally {
      setBusySim(false);
    }
  };

  const handleCreateTemplate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tplName.trim() || !tplBody.trim()) return;
    setBusyTpl(true);
    try {
      await onCreateTemplate({
        name: tplName.trim(),
        description: tplDesc.trim() || undefined,
        body: tplBody.trim(),
      });
      setTplName('');
      setTplDesc('');
      setTplBody('');
      setShowNewTemplate(false);
    } finally {
      setBusyTpl(false);
    }
  };

  const handleCopyTemplate = async (id: string, body: string, name: string) => {
    await onCopy(body, `Template "${name}"`);
    setCopiedId(id);
    window.setTimeout(() => {
      setCopiedId((cur) => (cur === id ? null : cur));
    }, 1600);
  };

  return (
    <>
      <div className="toolbar">
        <div className="filter-pills">
          <button
            type="button"
            className={`filter-pill ${subView === 'incoming' ? 'active' : ''}`}
            onClick={() => setSubView('incoming')}
          >
            Incoming Replies ({snapshot.incomingMessages.length})
          </button>
          <button
            type="button"
            className={`filter-pill ${subView === 'templates' ? 'active' : ''}`}
            onClick={() => setSubView('templates')}
          >
            Templates Library ({snapshot.templates.length})
          </button>
        </div>

        {subView === 'templates' && (
          <button
            type="button"
            className={`btn btn-sm ${showNewTemplate ? 'btn-secondary' : 'btn-primary'}`}
            onClick={() => setShowNewTemplate((v) => !v)}
          >
            {showNewTemplate ? <X size={13} /> : <Plus size={13} />}
            {showNewTemplate ? 'Close' : 'New Template'}
          </button>
        )}
      </div>

      {subView === 'incoming' && (
        <>
          {snapshot.incomingMessages.length === 0 ? (
            <div className="empty-state">
              <div className="empty-icon">
                <Inbox size={20} />
              </div>
              <p className="empty-title">No incoming replies captured yet</p>
              <p className="empty-desc">
                Incoming WhatsApp messages received while WhatsAgent is running appear here and are
                shared with your connected AI agents automatically.
              </p>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {snapshot.incomingMessages.map((msg) => (
                <article key={msg.id} className="incoming-card">
                  <div className="card-header">
                    <div style={{ minWidth: 0 }}>
                      <div className="meta-row">
                        <strong style={{ color: 'var(--text-primary)', fontSize: 12.5 }}>
                          {msg.senderName}
                        </strong>
                        {msg.phoneNumber && (
                          <span className="mono" style={{ fontSize: 11 }}>
                            {msg.phoneNumber}
                          </span>
                        )}
                        {msg.isGroup && <span className="badge badge-neutral">Group</span>}
                      </div>
                    </div>

                    <div className="card-actions">
                      <span
                        className="mono"
                        style={{ fontSize: 10.5, color: 'var(--text-muted)' }}
                        title={formatClock(msg.timestamp)}
                      >
                        {formatTimeAgo(msg.timestamp)}
                      </span>
                      <button
                        type="button"
                        className="icon-btn"
                        title="Open chat in WhatsApp"
                        onClick={() => onOpenChat(msg.chatId)}
                      >
                        <ExternalLink size={12.5} />
                      </button>
                    </div>
                  </div>

                  <div className="message-box" style={{ padding: '7px 10px' }}>
                    {msg.body}
                  </div>
                </article>
              ))}
            </div>
          )}
        </>
      )}

      {subView === 'templates' && (
        <>
          {showNewTemplate && (
            <form className="card highlight form-stack" onSubmit={handleCreateTemplate}>
              <div className="card-header">
                <div>
                  <h3 className="card-title">
                    <FileText size={14} style={{ color: 'var(--accent-hover)' }} />
                    Create Reusable Template
                  </h3>
                  <p className="card-subtitle">
                    Shared across the Campaign Builder and all connected MCP / REST AI agents.
                  </p>
                </div>
              </div>

              <div className="form-field">
                <label className="form-label">Template Name</label>
                <input
                  type="text"
                  className="field-input"
                  placeholder="e.g. School Trip Reminder"
                  value={tplName}
                  onChange={(e) => setTplName(e.target.value)}
                  required
                />
              </div>

              <div className="form-field">
                <label className="form-label">Description (optional)</label>
                <input
                  type="text"
                  className="field-input"
                  placeholder="When agents should pick this template"
                  value={tplDesc}
                  onChange={(e) => setTplDesc(e.target.value)}
                />
              </div>

              <div className="form-field">
                <label className="form-label">
                  <span>Template Body</span>
                  <span className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                    Variables like {'{{name}}'} auto-detected
                  </span>
                </label>
                <textarea
                  className="field-textarea"
                  placeholder="Hi {{name}}, reminder that {{student}}'s event starts at {{time}}."
                  value={tplBody}
                  onChange={(e) => setTplBody(e.target.value)}
                  required
                />
              </div>

              <div className="card-footer" style={{ justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setShowNewTemplate(false)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn btn-primary btn-sm"
                  disabled={busyTpl || !tplName.trim() || !tplBody.trim()}
                >
                  <Plus size={13} />
                  {busyTpl ? 'Saving…' : 'Save Template'}
                </button>
              </div>
            </form>
          )}

          {snapshot.templates.length === 0 ? (
            <div className="empty-state">
              <div className="empty-icon">
                <FileText size={20} />
              </div>
              <p className="empty-title">No message templates saved</p>
              <p className="empty-desc">
                Create reusable {'{{variable}}'} templates that both you and your AI agents can use
                for consistent, personalized outreach.
              </p>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => setShowNewTemplate(true)}
              >
                <Plus size={13} />
                Create First Template
              </button>
            </div>
          ) : (
            snapshot.templates.map((tpl) => (
              <article key={tpl.id} className="card">
                <div className="card-header">
                  <div style={{ minWidth: 0 }}>
                    <h3 className="card-title">{tpl.name}</h3>
                    {tpl.description && <p className="card-subtitle">{tpl.description}</p>}
                  </div>
                  <div className="card-actions">
                    <button
                      type="button"
                      className="icon-btn"
                      title="Copy template body"
                      onClick={() => handleCopyTemplate(tpl.id, tpl.body, tpl.name)}
                    >
                      {copiedId === tpl.id ? (
                        <Check size={13} style={{ color: 'var(--accent-hover)' }} />
                      ) : (
                        <Copy size={13} />
                      )}
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      title="Delete template"
                      onClick={() => onDeleteTemplate(tpl.id)}
                    >
                      <Trash2 size={13} style={{ color: 'var(--danger)' }} />
                    </button>
                  </div>
                </div>

                <div className="message-box">{tpl.body}</div>

                {tpl.variables.length > 0 && (
                  <div className="chip-list">
                    {tpl.variables.map((v) => (
                      <span key={v} className="badge badge-neutral mono">
                        {`{{${v}}}`}
                      </span>
                    ))}
                  </div>
                )}
              </article>
            ))
          )}
        </>
      )}
    </>
  );
};
