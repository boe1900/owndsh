export interface RemoteAuditEvent {
  readonly action: 'REMOTE_CONNECTED' | 'REMOTE_CLOSED' | 'REMOTE_REVOKED' | 'REMOTE_PROTOCOL_ERROR'
  readonly linkId?: string
  readonly deviceId?: string
  readonly code?: string
  readonly occurredAt: string
}

export type RemoteAuditSink = (event: RemoteAuditEvent) => void

export function auditRemoteEvent(sink: RemoteAuditSink, event: Omit<RemoteAuditEvent, 'occurredAt'>): void {
  sink({ ...event, occurredAt: new Date().toISOString() })
}
