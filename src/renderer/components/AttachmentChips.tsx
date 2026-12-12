import React from 'react';
import { FileImage, FileText, Paperclip, X } from 'lucide-react';
import type { MessageAttachment } from '../../shared/types';
import { formatBytes } from '../types';

interface AttachmentChipsProps {
  attachments?: MessageAttachment[];
  onRemove?: (index: number) => void;
}

export const AttachmentChips: React.FC<AttachmentChipsProps> = ({ attachments, onRemove }) => {
  if (!attachments || attachments.length === 0) return null;

  return (
    <div className="attachment-list">
      {attachments.map((att, idx) => {
        const isImage = att.mimeType.startsWith('image/');
        const isPdfOrDoc =
          att.mimeType.includes('pdf') ||
          att.mimeType.includes('document') ||
          att.mimeType.includes('text');
        const sizeLabel = formatBytes(att.sizeBytes);
        const shortMime = att.mimeType.split('/')[1]?.toUpperCase() || att.mimeType;

        return (
          <span
            key={`${att.filePath}-${idx}`}
            className="attachment-chip"
            title={`${att.filename} (${att.mimeType}${sizeLabel ? `, ${sizeLabel}` : ''})`}
          >
            {isImage ? (
              <FileImage size={13} style={{ color: 'var(--info)', flexShrink: 0 }} />
            ) : isPdfOrDoc ? (
              <FileText size={13} style={{ color: 'var(--accent-hover)', flexShrink: 0 }} />
            ) : (
              <Paperclip size={13} style={{ color: 'var(--text-secondary)', flexShrink: 0 }} />
            )}
            <span className="attachment-chip-name">{att.filename}</span>
            <span className="attachment-chip-meta">
              {sizeLabel ? `${sizeLabel} · ` : ''}
              {shortMime}
            </span>
            {onRemove && (
              <button
                type="button"
                className="chip-remove"
                title="Remove attachment"
                onClick={() => onRemove(idx)}
              >
                <X size={12} />
              </button>
            )}
          </span>
        );
      })}
    </div>
  );
};
