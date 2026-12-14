package com.owndsh.enterprise.common.api;

/**
 * 模型集资源占用详情。
 */
public record ModelSetInUseDetails(long modelGrantCount, long quotaPolicyCount) {
    public ModelSetInUseDetails {
        if (modelGrantCount < 0 || quotaPolicyCount < 0) {
            throw new IllegalArgumentException("资源占用计数不能为负数");
        }
    }
}
