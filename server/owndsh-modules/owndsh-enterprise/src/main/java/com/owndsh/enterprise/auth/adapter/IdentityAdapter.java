package com.owndsh.enterprise.auth.adapter;

import com.owndsh.enterprise.auth.domain.IdentityCredential;
import com.owndsh.enterprise.auth.domain.IdentityPrincipal;
import com.owndsh.enterprise.auth.domain.IdentitySource;
import com.owndsh.enterprise.auth.domain.IdentitySourceType;

/**
 * 企业身份适配器。
 */
public interface IdentityAdapter {
    IdentitySourceType type();

    IdentityPrincipal authenticate(IdentitySource source, IdentityCredential credential);

    IdentitySourceConnection testConnection(IdentitySource source);
}
