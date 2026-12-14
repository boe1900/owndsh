package com.owndsh.enterprise.session.application;

import com.owndsh.enterprise.audit.AuditAction;
import com.owndsh.enterprise.audit.AuditMetadata;

public sealed interface SessionAuditMetadata extends AuditMetadata permits
    SessionAuditMetadata.BatchAppended,
    SessionAuditMetadata.Exported,
    SessionAuditMetadata.Restored,
    SessionAuditMetadata.ContentRead,
    SessionAuditMetadata.Deleted,
    SessionAuditMetadata.Expired {

    record BatchAppended(long fromSeq, long toSeq, int eventCount) implements SessionAuditMetadata {
        @Override
        public AuditAction action() {
            return AuditAction.SESSION_BATCH_APPENDED;
        }
    }

    record Exported(long fromSeq, long toSeq, int eventCount) implements SessionAuditMetadata {
        @Override
        public AuditAction action() {
            return AuditAction.SESSION_EXPORTED;
        }
    }

    record Restored(String restoredSessionId, long eventCount) implements SessionAuditMetadata {
        @Override
        public AuditAction action() {
            return AuditAction.SESSION_RESTORED;
        }
    }

    record ContentRead(long fromSeq, long toSeq, int eventCount) implements SessionAuditMetadata {
        @Override
        public AuditAction action() {
            return AuditAction.SESSION_CONTENT_READ;
        }
    }

    record Deleted(String previousStatus, long eventCount) implements SessionAuditMetadata {
        @Override
        public AuditAction action() {
            return AuditAction.SESSION_DELETED;
        }
    }

    record Expired(long lastSeq, long eventCount) implements SessionAuditMetadata {
        @Override
        public AuditAction action() {
            return AuditAction.SESSION_EXPIRED;
        }
    }
}
