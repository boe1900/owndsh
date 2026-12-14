import { REMOTE_CAPABILITIES, type RemoteCapability } from '@owndsh/contracts'
import { REMOTE_CORE_VERSION } from '@owndsh/remote-core'

export interface HostCapabilityDescriptor {
  readonly protocolVersion: typeof REMOTE_CORE_VERSION
  readonly capabilities: readonly RemoteCapability[]
}

export function probeHostCapabilities(): HostCapabilityDescriptor {
  return { protocolVersion: REMOTE_CORE_VERSION, capabilities: [...REMOTE_CAPABILITIES] }
}
