import { Context } from '@deepseek-ai/cordis'
import { Peer } from '@deepseek-ai/dsh-client-connection'
import type { DshCarrierContext } from '../src/remote/dsh-carrier.js'

type Ports = Pick<DshCarrierContext, 'connection' | 'typertGateway'>
type Open = Ports['typertGateway']['wireStream']['open']

export function nativeGatewayFixture({
  open = async function* () {},
  onAdmit,
  onRelease,
}: { open?: Open; onAdmit?: (headers: Headers) => void; onRelease?: () => void } = {}): Ports {
  const peer = new Peer(new Context(), { principal: { kind: 'owner' }, interactions: 'answer' })
  return {
    connection: {
      authenticatedUrl: (url) => url,
      admitConnection: ({ headers }) => {
        onAdmit?.(new Headers(headers as HeadersInit))
        return { peer, release: async () => { onRelease?.(); await peer.dispose() } }
      },
    },
    typertGateway: {
      wireStream: { open, failure: () => ({ code: 'gateway/internal', message: 'Fixture stream failed.', details: {} }) },
    },
  }
}
