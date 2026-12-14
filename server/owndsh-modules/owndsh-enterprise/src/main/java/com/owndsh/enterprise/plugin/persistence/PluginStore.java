package com.owndsh.enterprise.plugin.persistence;

import com.owndsh.enterprise.plugin.domain.PluginAssignment;
import com.owndsh.enterprise.plugin.domain.PluginPackage;
import com.owndsh.enterprise.plugin.domain.PluginVersion;
import com.owndsh.enterprise.plugin.domain.RuntimePluginAssignment;

import java.util.List;
import java.util.Optional;

public interface PluginStore {
    Optional<PluginPackage> findPackageByNameForUpdate(String tenantId, String packageName);

    Optional<PluginPackage> findPackageById(String tenantId, long packageId);

    Optional<PluginPackage> findPackageByIdForUpdate(String tenantId, long packageId);

    List<PluginPackage> listPackages(String tenantId, long afterId, int limit);

    void insertPackage(PluginPackage pluginPackage);

    boolean incrementPackageRevision(String tenantId, long packageId, long expectedRevision);

    Optional<PluginVersion> findExistingVersion(
        String tenantId,
        String packageName,
        String version
    );

    Optional<PluginVersion> findVersion(String tenantId, long versionId);

    List<PluginVersion> listVersions(String tenantId, long packageId);

    void insertVersion(PluginVersion version);

    boolean transitionVersion(
        String tenantId,
        long versionId,
        PluginVersion.Status from,
        PluginVersion.Status to,
        long expectedRevision
    );

    List<PluginAssignment> listAssignments(String tenantId, long packageId);

    void deleteAssignments(String tenantId, long packageId);

    void deletePackage(String tenantId, long packageId);

    void deleteVersion(String tenantId, long packageId, long versionId);

    void insertAssignment(PluginAssignment assignment);

    int upgradeAssignments(String tenantId, long packageId, long sourceVersionId, long targetVersionId);

    boolean subjectExists(PluginAssignment.SubjectType subjectType, long subjectId);

    List<RuntimePluginAssignment> findEffectiveAssignments(
        String tenantId,
        long userId,
        Long departmentId
    );

}
