package com.owndsh.enterprise.auth.application;

/**
 * LOCAL 登录验证码验证端口。
 */
@FunctionalInterface
public interface CaptchaVerifier {
    boolean verify(String username, String captchaId, String answer);
}
