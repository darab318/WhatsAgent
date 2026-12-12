import React, { useMemo, useState } from 'react';
import { Activity, ChevronDown, ChevronRight, Search } from 'lucide-react';
import type { AuditActionType, AuditLogEntry } from '../../shared/types';
import { formatClock } from '../types';

interface ActivityTabProps {
  logs: AuditLogEntry[];
}

type CategoryFilter = 'all' | 'reads' | 'writes' | 'campaigns' | 'system';
type StatusFilter = 'all' | 'ok' | 'warning' | 'error';

const READ_ACTIONS = new Set<AuditActionType>([
  'status_check',
  'list_chats',
  'get_messages',
  'search_contacts',
  'incoming_message',
]);

const WRITE_ACTIONS = new Set<AuditActionType>([
  'queue_message',
  'approve_item',
  'reject_item',
  'send_message',
  'send_failed',
]);

const CAMPAIGN_ACTIONS = new Set<AuditActionType>([
  'create_campaign',
  'campaign_started',
  'campaign_scheduled',
  'campaign_paused',
  'campaign_cancelled',
  'campaign_completed',
]);

const SYSTEM_ACTIONS = new Set<AuditActionType>([
  'template_created',
  'template_deleted',
  'agent_profile_updated',
  'api_key_rotated',
  'webhook_updated',
  'settings_updated',
]);

export const ActivityTab: React.FC<ActivityTabProps> = ({ logs }) => {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<CategoryFilter>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const filteredLogs = useMemo(() => {
    const q = query.trim().toLowerCase();
    return logs.filter((entry) => {
      if (statusFilter !== 'all' && entry.status !== statusFilter) return false;
      if (category === 'reads' && !READ_ACTIONS.has(entry.action)) return false;
      if (category === 'writes' && !WRITE_ACTIONS.has(entry.action)) return false;
      if (category === 'campaigns' && !CAMPAIGN_ACTIONS.has(entry.action)) return false;
      if (category === 'system' && !SYSTEM_ACTIONS.has(entry.action)) return false;

      if (q) {
        const haystack = `${entry.agentName} ${entry.action} ${entry.summary}`.toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [logs, query, category, statusFilter]);

  return (
    <>
      <div className="toolbar">
        <div className="search-input-wrap">
          <Search size={13} className="search-icon" />
          <input
            type="text"
            className="text-input"
            placeholder="Filter by agent, action, or summary…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      </div>

      <div className="toolbar">
        <div className="filter-pills">
          {(['all', 'writes', 'campaigns', 'reads', 'system'] as CategoryFilter[]).map((cat) => (
            <button
              key={cat}
              type="button"
              className={`filter-pill ${category === cat ? 'active' : ''}`}
              onClick={() => setCategory(cat)}
            >
              {cat === 'all'
                ? 'All'
                : cat === 'writes'
                  ? 'Sends & Approvals'
                  : cat === 'reads'
                    ? 'Reads & Inbox'
                    : cat.charAt(0).toUpperCase() + cat.slice(1)}
            </button>
          ))}
        </div>

        <div className="filter-pills">
          {(['all', 'ok', 'warning', 'error'] as StatusFilter[]).map((st) => (
            <button
              key={st}
              type="button"
              className={`filter-pill ${statusFilter === st ? 'active' : ''}`}
              onClick={() => setStatusFilter(st)}
            >
              {st.toUpperCase()}
            </button>
          ))}
        </div>
      </div>

      {filteredLogs.length === 0 ? (
        <div className="empty-state">
          <div className="empty-icon">
            <Activity size={20} />
          </div>
          <p className="empty-title">No audit events found</p>
          <p className="empty-desc">
            Every chat read, incoming reply, message queue, approval decision, key rotation, and
            webhook update is logged here in real time.
          </p>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {filteredLogs.map((entry) => {
            const isExpanded = expandedId === entry.id;
            const hasDetails = Boolean(entry.details && Object.keys(entry.details).length > 0);
            return (
              <div
                key={entry.id}
                className="log-item"
                onClick={() => hasDetails && setExpandedId(isExpanded ? null : entry.id)}
              >
                <div className="log-top">
                  <div className="meta-row">
                    {hasDetails ? (
                      isExpanded ? (
                        <ChevronDown size={12} />
                      ) : (
                        <ChevronRight size={12} />
                      )
                    ) : null}
                    <span className={`badge badge-${entry.status}`}>{entry.action}</span>
                    <span className="badge badge-agent">{entry.agentName}</span>
                  </div>
                  <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                    {formatClock(entry.timestamp)}
                  </span>
                </div>
                <div className="log-summary">{entry.summary}</div>
                {isExpanded && hasDetails && (
                  <pre className="log-details">{JSON.stringify(entry.details, null, 2)}</pre>
                )}
              </div>
            );
          })}
        </div>
      )}
    </>
  );
};
