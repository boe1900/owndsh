package com.owndsh.enterprise.model.web;

import com.owndsh.enterprise.model.application.ModelGrantSpec;
import com.owndsh.enterprise.model.domain.GrantResourceType;
import com.owndsh.enterprise.model.domain.GrantSubjectType;
import com.owndsh.enterprise.model.domain.ModelStatus;

import java.util.List;

public record ModelGrantWriteRequest(
    GrantResourceType resourceType,
    long resourceId,
    GrantSubjectType subjectType,
    List<Long> subjectIds,
    ModelStatus status
) {
    public ModelGrantSpec spec() {
        return new ModelGrantSpec(resourceType, resourceId, subjectType, subjectIds, status);
    }
}
