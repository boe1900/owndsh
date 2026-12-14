package com.owndsh.enterprise.auth.application;

/**
 * 当前平台会话因设备撤销而失效。
 */
public final class PlatformSessionRevokedException extends RuntimeException {
    public PlatformSessionRevokedException() {
        super("平台设备会话已撤销", null, false, false);
    }
}
