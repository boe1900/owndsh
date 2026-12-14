package com.owndsh.enterprise.model.web;

import com.owndsh.enterprise.model.domain.GrantResourceType;
import com.owndsh.enterprise.model.domain.GrantSubjectType;
import com.owndsh.enterprise.model.domain.ModelGrant;
import com.owndsh.enterprise.model.domain.ModelStatus;
import java.time.Instant;
import java.util.List;

public record ModelGrantView(
    String id,
    GrantResourceType resourceType,
    String resourceId,
    String resourceName,
    GrantSubjectType subjectType,
    List<SubjectView> subjects,
    ModelStatus status,
    long revision,
    Instant createdAt,
    Instant updatedAt
) {
    public static ModelGrantView from(ModelGrant grant) {
        return new ModelGrantView(
            Long.toString(grant.id()), grant.resourceType(), Long.toString(grant.resourceId()), grant.resourceName(),
            grant.subjectType(),
            grant.subjects().stream().map(subject -> new SubjectView(
                Long.toString(subject.subjectId()), subject.subjectName()
            )).toList(),
            grant.status(), grant.revision(), grant.createdAt(), grant.updatedAt()
        );
    }

    public record SubjectView(String subjectId, String subjectName) {
    }
}
