import { probeHostCapabilities, type HostCapabilityDescriptor } from './capability-probe.js'

export type HostRemotePresence = 'READY' | 'REFRESHING' | 'SIGNED_OUT' | 'REVOKED'

export interface HostBridge {
  capabilities(): HostCapabilityDescriptor
  remoteEnabled(): boolean
  setRemoteEnabled(enabled: boolean): void
  presence(): HostRemotePresence
  setPresence(state: HostRemotePresence): void
  resetAfterExplicitRecovery(): void
  close(): void
}

export class DefaultHostBridge implements HostBridge {
  private state: HostRemotePresence = 'SIGNED_OUT'
  private enabled: boolean

  constructor(remoteEnabled = true) {
    this.enabled = remoteEnabled
  }

  capabilities(): HostCapabilityDescriptor {
    return probeHostCapabilities()
  }

  remoteEnabled(): boolean {
    return this.enabled
  }

  setRemoteEnabled(enabled: boolean): void {
    this.enabled = enabled
  }

  presence(): HostRemotePresence {
    return this.state
  }

  setPresence(state: HostRemotePresence): void {
    if (this.state === 'REVOKED' && state !== 'REVOKED') return
    this.state = state
  }

  resetAfterExplicitRecovery(): void {
    if (this.state === 'REVOKED') this.state = 'SIGNED_OUT'
  }

  close(): void {
    if (this.state !== 'REVOKED') this.state = 'SIGNED_OUT'
  }
}
