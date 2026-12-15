import { Context } from '@deepseek-ai/cordis'
import { Peer } from '@deepseek-ai/dsh-client-connection'
import type { DshCarrierContext } from '../src/remote/dsh-carrier.js'

type Ports = Pick<DshCarrierContext, 'connection' | 'typertGateway'>
type Open = Ports['typertGateway']['wireStream']['open']
type StreamSource = (...args: Parameters<Open>) => ReturnType<Open> | Awaited<ReturnType<Open>>

export function nativeGatewayFixture({
  open = async () => (async function* () {})(),
  onRelease,
}: { open?: StreamSource; onRelease?: () => void } = {}): Ports {
  return {
    connection: {
      authentication: { register: () => async () => {} },
      createPeer(options) {
        const peer = new Peer(new Context(), options)
        if (onRelease) peer.signal.addEventListener('abort', onRelease, { once: true })
        return peer
      },
      createSharedFetchHandler: () => ({
        requestBodyMode: () => 'buffered',
        fetch: request => fetch(request),
      }),
    },
    typertGateway: {
      wireStream: { open: async (...args) => open(...args), failure: () => ({ code: 'gateway/internal', message: 'Fixture stream failed.', details: {} }) },
    },
  }
}
