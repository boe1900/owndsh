import { Context } from '@deepseek-ai/cordis'
import { Peer } from '@deepseek-ai/dsh-client-connection'
import type { DshCarrierContext } from '../src/remote/dsh-carrier.js'

type Ports = Pick<DshCarrierContext, 'connection' | 'typertGateway'>
type Open = Ports['typertGateway']['wireStream']['open']

export function nativeGatewayFixture({
  open = async function* () {},
  onRelease,
}: { open?: Open; onRelease?: () => void } = {}): Ports {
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
      wireStream: { open, failure: () => ({ code: 'gateway/internal', message: 'Fixture stream failed.', details: {} }) },
    },
  }
}
