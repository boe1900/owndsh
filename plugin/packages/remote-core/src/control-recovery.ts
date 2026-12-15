import type { RemoteControlFrame } from '@owndsh/contracts'
import type { SecureLinkConnection, SecureLinkOptions } from './secure-link.js'
import { remoteFrameId } from './carrier-types.js'
import { retryableDial } from './recovery.js'

interface Channel {
  connection: SecureLinkConnection
  serverNow: () => number
  close?: () => void
}
interface Handoff {
  readonly leaseId: string
  readonly timer: ReturnType<typeof setTimeout>
  readonly deadline: number
  readonly wallDeadline: number
  attempt: number
  retry?: ReturnType<typeof setTimeout>
  pending?: AbortController
  confirmed: boolean
}

const WINDOW_MS = 10_000
const NETWORK = 'ENT_REMOTE_NETWORK'

// A handoff owns only the control socket. It never sees a Noise key or a data frame.
export class ControlRecovery {
  private channel: Channel | undefined
  private handoff: Handoff | undefined
  private readonly controller: boolean
  constructor(private readonly options: SecureLinkOptions, private readonly fail: (code: string) => void) {
    this.controller = options.role === 'controller'
    this.channel = { connection: options.connection, serverNow: options.serverNow,
      ...(options.closeControl && { close: options.closeControl }) }
  }
  get current() { return this.channel?.connection }
  get detached() { return !!this.handoff }
  get expired() {
    return !!this.handoff && (performance.now() >= this.handoff.deadline || Date.now() >= this.handoff.wallDeadline)
  }
  serverNow(): number {
    if (!this.channel) throw new Error('ENT_REMOTE_CLOSED')
    return this.channel.serverNow()
  }
  private samePolicy(connection: SecureLinkConnection): boolean {
    const original = this.options.connection
    return !!original.relayOnly === !!connection.relayOnly && !!original.splitRelay === !!connection.splitRelay
  }
  replaceHost(connection: SecureLinkConnection, serverNow: () => number): void {
    if (this.controller || !this.handoff || !this.samePolicy(connection) || connection.currentState() !== 'READY') {
      this.fail('ENT_REMOTE_DENIED')
      return
    }
    this.channel = { connection, serverNow }
    this.handoff.confirmed = false
  }

  detach(leaseId: string, socketClosed: boolean): void {
    if (this.controller && !this.options.reconnectControl) { this.fail(NETWORK); return }
    const window = this.handoff ??= {
      leaseId, timer: setTimeout(() => this.fail(NETWORK), WINDOW_MS), attempt: 0, confirmed: false,
      deadline: performance.now() + WINDOW_MS, wallDeadline: Date.now() + WINDOW_MS,
    }
    window.confirmed = false
    if (socketClosed || this.controller) this.dropChannel()
    if (!this.controller || window.retry || window.pending) return
    const delay = Math.min(2_000, 400 * 2 ** window.attempt++) * (0.5 + Math.random() / 2)
    window.retry = setTimeout(() => {
      delete window.retry
      void this.reconnect(window)
    }, delay)
  }

  private async reconnect(window: Handoff): Promise<void> {
    if (window !== this.handoff || this.expired) return
    const dial = window.pending = new AbortController()
    try {
      const channel = await this.options.reconnectControl!(dial.signal)
      if (window !== this.handoff || this.expired) { channel.close(); return }
      delete window.pending
      if (!this.samePolicy(channel.connection)) { channel.close(); this.fail('ENT_REMOTE_DENIED'); return }
      if (channel.connection.currentState() !== 'READY') { channel.close(); throw new Error(NETWORK) }
      this.channel = channel
      window.confirmed = true
      channel.connection.send({ v: 1, type: 'connection.resume', id: remoteFrameId(), ts: Date.now(),
        payload: { linkId: this.options.linkId, leaseId: window.leaseId,
          deviceId: this.options.hostDeviceId, controllerId: this.options.controllerId } })
    } catch (error) {
      if (window !== this.handoff) return
      delete window.pending
      this.error(error instanceof Error ? error.message : 'ENT_REMOTE_CLOSED')
    }
  }

  error(code: string): void {
    if (this.controller && this.handoff && (retryableDial.has(code) || code === 'ENT_REMOTE_BUSY')) {
      this.detach(this.handoff.leaseId, true)
    } else this.fail(code)
  }

  confirm(request: Extract<RemoteControlFrame, { type: 'connection.resume' }>['payload']): void {
    const window = this.handoff
    if (this.controller || !window || !this.channel || request.leaseId !== window.leaseId ||
        request.controllerId !== this.options.controllerId || request.deviceId !== this.options.hostDeviceId) {
      throw new Error('ENT_REMOTE_DENIED')
    }
    window.confirmed = true
    this.channel.connection.send({ v: 1, type: 'connection.resume.accept', id: remoteFrameId(), ts: Date.now(),
      payload: { linkId: this.options.linkId, leaseId: window.leaseId } })
  }

  complete(leaseId: string, nextLeaseId: string): void {
    if (!this.handoff?.confirmed || leaseId !== this.handoff.leaseId || nextLeaseId === leaseId || this.expired) {
      throw new Error('ENT_REMOTE_LEASE')
    }
    clearTimeout(this.handoff.timer)
    this.handoff = undefined
  }

  private dropChannel(): void {
    const previous = this.channel
    this.channel = undefined
    previous?.close?.()
  }

  close(): void {
    const window = this.handoff
    this.handoff = undefined
    if (window) {
      clearTimeout(window.timer)
      clearTimeout(window.retry)
      window.pending?.abort()
    }
    this.dropChannel()
  }
}
