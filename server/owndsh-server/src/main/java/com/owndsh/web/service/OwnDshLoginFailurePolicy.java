package com.owndsh.web.service;

import lombok.RequiredArgsConstructor;
import com.owndsh.common.core.enums.LoginType;
import com.owndsh.enterprise.auth.adapter.LoginFailurePolicy;
import org.springframework.stereotype.Component;

import java.util.function.BooleanSupplier;

/**
 * 企业本地登录失败策略的 Host 适配器。
 */
@Component
@RequiredArgsConstructor
public class OwnDshLoginFailurePolicy implements LoginFailurePolicy {
    private final SysLoginService loginService;

    @Override
    public void verify(String username, BooleanSupplier failed) {
        loginService.checkLogin(LoginType.PASSWORD, username, failed::getAsBoolean);
    }
}
