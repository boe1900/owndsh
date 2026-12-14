package com.owndsh.enterprise.common.api;

/**
 * Revision 冲突详情。
 */
public record RevisionConflictDetails(long actualRevision, long expectedRevision) {
    public RevisionConflictDetails {
        if (actualRevision < 0 || expectedRevision < 0) {
            throw new IllegalArgumentException("revision 不能为负数");
        }
    }
}
