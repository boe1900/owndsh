package com.owndsh.enterprise.auth;

import com.owndsh.enterprise.auth.web.LegacyLoginController;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@Tag("dev")
class LegacyLoginControllerTest {
    @Test
    void redirectsLegacyTransactionsToTheOnlyLoginForm() throws Exception {
        var mvc = MockMvcBuilders.standaloneSetup(new LegacyLoginController()).build();
        mvc.perform(get("/enterprise/auth/login.html").param("transaction_id", "tx_legacy")
                .param("source_id", "7").param("login_error", "1"))
            .andExpect(status().isSeeOther())
            .andExpect(header().string("Cache-Control", "no-store"))
            .andExpect(redirectedUrl("/login?transaction_id=tx_legacy&source_id=7&login_error=1"));
        mvc.perform(get("/enterprise/auth/login.html").param("transaction_id", "https://attacker.example/?a=1&b=2"))
            .andExpect(status().isSeeOther())
            .andExpect(header().string("Location", org.hamcrest.Matchers.startsWith("/login?transaction_id=")));
    }
}
