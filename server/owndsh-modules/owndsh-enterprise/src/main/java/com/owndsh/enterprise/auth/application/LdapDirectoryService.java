package com.owndsh.enterprise.auth.application;

import com.owndsh.enterprise.auth.adapter.LdapIdentityAdapter;
import com.owndsh.enterprise.auth.domain.IdentitySource;
import com.owndsh.enterprise.auth.domain.IdentitySourceStatus;
import com.owndsh.enterprise.auth.domain.IdentitySourceType;
import com.owndsh.enterprise.auth.domain.LdapDirectory;
import com.owndsh.enterprise.auth.persistence.IdentitySourceStore;

import java.util.List;
import java.util.Objects;

public final class LdapDirectoryService {
    private final IdentitySourceStore sources;
    private final LdapIdentityAdapter ldap;
    private final ExternalIdentityService identities;

    public LdapDirectoryService(
        IdentitySourceStore sources,
        LdapIdentityAdapter ldap,
        ExternalIdentityService identities
    ) {
        this.sources = Objects.requireNonNull(sources, "sources");
        this.ldap = Objects.requireNonNull(ldap, "ldap");
        this.identities = Objects.requireNonNull(identities, "identities");
    }

    public List<LdapDirectory.User> searchUsers(String tenantId, long sourceId, String query, int limit) {
        return ldap.searchUsers(requireActiveLdap(tenantId, sourceId), query, limit);
    }

    public List<LdapDirectory.Group> searchGroups(String tenantId, long sourceId, String query, int limit) {
        return ldap.searchGroups(requireActiveLdap(tenantId, sourceId), query, limit);
    }

    public IdentityLinkResult importUser(IdentityMutationContext context, long sourceId, String dn) {
        IdentitySource source = requireActiveLdap(context.tenantId(), sourceId);
        return identities.importIdentity(context, ldap.readUser(source, dn));
    }

    private IdentitySource requireActiveLdap(String tenantId, long sourceId) {
        IdentitySource source = sources.find(tenantId, sourceId)
            .orElseThrow(IdentityResourceNotFoundException::new);
        if (source.type() != IdentitySourceType.LDAP || source.status() != IdentitySourceStatus.ACTIVE) {
            throw new IllegalArgumentException("身份源不是启用的 LDAP 来源");
        }
        return source;
    }
}
