package com.owndsh.enterprise.revision;

/**
 * optimistic revision 冲突。
 */
public final class RevisionConflictException extends RuntimeException {
    public static final String ERROR_CODE = "ENT_REVISION_CONFLICT";
    private static final long serialVersionUID = 1L;

    private final long expectedRevision;
    private final long currentRevision;

    public RevisionConflictException(long expectedRevision, long currentRevision) {
        super("revision 冲突");
        this.expectedRevision = expectedRevision;
        this.currentRevision = currentRevision;
    }

    public String errorCode() {
        return ERROR_CODE;
    }

    public long expectedRevision() {
        return expectedRevision;
    }

    public long currentRevision() {
        return currentRevision;
    }
}
