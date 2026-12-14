import { decideBrowserAuthorization, getBrowserIdentity } from '@/api/generated/sdk.gen';
import type { AuthSourcesData, BrowserMember } from '@/api/generated/types.gen';
import { AuthRequiredError } from './session';

const MOBILE_CALLBACK_URI = 'com.owndsh.mobile://oauth/callback';

export async function loadBrowserIdentity() {
  const result = await getBrowserIdentity();
  if (result.response?.status === 401) throw new AuthRequiredError();
  if (result.error || !result.data) throw result.error ?? new Error('ENT_PLATFORM_UNAVAILABLE');
  return result.data.data;
}

export async function decideClientAuthorization(
  transaction: Pick<AuthSourcesData, 'transactionId' | 'csrfToken'>, member: BrowserMember, approved: boolean
) {
  const result = await decideBrowserAuthorization({ body: {
    transactionId: transaction.transactionId, csrfToken: transaction.csrfToken, userId: member.id, approved
  } });
  if (result.response?.status === 401) throw new AuthRequiredError();
  if (result.error || !result.data) throw new Error('ENT_AUTH_SESSION_EXPIRED');
  const redirectUri = result.data.data.redirectUri;
  const callback = new URL(redirectUri);
  const nativeFields = [...callback.searchParams.keys()].sort().join(',');
  const nativeCallback = redirectUri.startsWith(`${MOBILE_CALLBACK_URI}?`) && !redirectUri.includes('#')
    && !!callback.searchParams.get('state')
    && (nativeFields === 'code,state' && !!callback.searchParams.get('code')
      || nativeFields === 'error,state' && callback.searchParams.get('error') === 'access_denied');
  const loopbackCallback = callback.protocol === 'http:' && callback.hostname === '127.0.0.1'
    && callback.pathname === '/callback' && !!callback.port && !callback.username && !callback.password;
  if (!nativeCallback && !loopbackCallback) {
    throw new Error('ENT_INVALID_REDIRECT_URI');
  }
  return callback.toString();
}
