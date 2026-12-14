package com.owndsh.enterprise.audit;

/**
 * 只追加审计持久化端口。
 */
@FunctionalInterface
public interface AuditSink {
    /**
     * 在调用方当前事务中追加事件。
     *
     * @param event 审计事件
     */
    void append(AuditEvent event);
}
