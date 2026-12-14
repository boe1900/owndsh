package com.owndsh.enterprise.quota.web;

import com.owndsh.enterprise.common.api.CursorPageMetadata;
import com.owndsh.enterprise.quota.persistence.UsageLedgerStore;

import java.util.List;

public record UsageLedgerPageView(
    List<UsageLedgerView> items,
    CursorPageMetadata page,
    Summary summary
) {
    public record Summary(
        long requests,
        long inputTokens,
        long outputTokens,
        long cacheTokens,
        long totalTokens,
        long chargedTokens,
        long unmeasuredRequests
    ) {
        static Summary from(UsageLedgerStore.UsageTotals value) {
            return new Summary(
                value.requests(), value.inputTokens(), value.outputTokens(), value.cacheTokens(), value.totalTokens(),
                value.chargedTokens(), value.unmeasuredRequests()
            );
        }
    }
}
