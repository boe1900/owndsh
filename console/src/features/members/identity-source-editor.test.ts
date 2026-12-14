import { describe, expect, it } from 'vitest';
import { buildIdentitySourceRequest, identitySourceDefaults } from './identity-source-editor';

describe('buildIdentitySourceRequest', () => {
  it('keeps create and update secret semantics explicit', () => {
    const value = { ...identitySourceDefaults(), name: 'Entra', issuer: 'https://id.example.com', clientId: 'console' };
    expect(() => buildIdentitySourceRequest(value, false)).toThrow('密钥不能为空');
    expect(buildIdentitySourceRequest({ ...value, secret: 'secret value' }, false)).toMatchObject({ secret: 'secret value' });
    expect(buildIdentitySourceRequest(value, true)).not.toHaveProperty('secret');

    expect(buildIdentitySourceRequest({ ...value, type: 'LOCAL', provisioningMode: 'JIT' }, true))
      .toMatchObject({ type: 'LOCAL', provisioningMode: 'LINK_ONLY' });
  });

  it('projects LDAP group discovery fields', () => {
    expect(buildIdentitySourceRequest({
      ...identitySourceDefaults(),
      type: 'LDAP',
      name: 'Corporate LDAP',
      ldapUrl: 'ldaps://ldap.example.com',
      baseDn: 'ou=people,dc=example,dc=com',
      managerDn: 'cn=reader,dc=example,dc=com',
      groupBaseDn: 'ou=groups,dc=example,dc=com',
      groupFilter: '(objectClass=groupOfNames)',
      groupNameAttribute: 'cn',
      secret: 'manager password'
    }, false)).toMatchObject({
      ldap: {
        groupBaseDn: 'ou=groups,dc=example,dc=com',
        groupFilter: '(objectClass=groupOfNames)',
        groupNameAttribute: 'cn'
      }
    });
  });
});
