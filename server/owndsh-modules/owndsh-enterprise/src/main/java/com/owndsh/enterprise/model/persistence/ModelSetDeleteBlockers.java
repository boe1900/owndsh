package com.owndsh.enterprise.model.persistence;

/**
 * 模型集删除阻塞项。
 */
public record ModelSetDeleteBlockers(long modelGrantCount, long quotaPolicyCount) {
    public ModelSetDeleteBlockers {
        if (modelGrantCount < 0 || quotaPolicyCount < 0) {
            throw new IllegalArgumentException("删除阻塞计数不能为负数");
        }
    }

    public boolean isEmpty() {
        return modelGrantCount == 0 && quotaPolicyCount == 0;
    }
}
