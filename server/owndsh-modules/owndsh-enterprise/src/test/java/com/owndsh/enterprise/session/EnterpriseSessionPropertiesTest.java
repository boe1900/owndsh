package com.owndsh.enterprise.session;

import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

@Tag("dev")
class EnterpriseSessionPropertiesTest {
    @Test
    void defaultsBatchLimitToOneMebibyte() {
        assertThat(new EnterpriseSessionProperties().getMaxBatchBytes()).isEqualTo(1_048_576);
    }
}
