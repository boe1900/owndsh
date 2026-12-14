package com.owndsh.enterprise.audit;

/**
 * revision 变化审计 metadata。
 *
 * @param previousRevision CAS 期望值
 * @param currentRevision CAS 成功后的值
 */
public record RevisionChangedMetadata(long previousRevision, long currentRevision) implements AuditMetadata {
    public RevisionChangedMetadata {
        if (previousRevision < 0 || currentRevision != previousRevision + 1) {
            throw new IllegalArgumentException("revision 必须原子递增 1");
        }
    }

    @Override
    public AuditAction action() {
        return AuditAction.CONFIG_CHANGED;
    }
}
