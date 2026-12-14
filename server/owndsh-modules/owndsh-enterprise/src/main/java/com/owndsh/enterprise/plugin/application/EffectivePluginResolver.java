package com.owndsh.enterprise.plugin.application;

import com.owndsh.enterprise.plugin.domain.RuntimePluginAssignment;
import com.owndsh.enterprise.plugin.persistence.PluginStore;
import com.owndsh.enterprise.revision.BootstrapRevisionStore;

import java.util.List;
import java.util.Objects;

public final class EffectivePluginResolver {
    private final PluginStore plugins;
    private final BootstrapRevisionStore revisions;

    public EffectivePluginResolver(PluginStore plugins, BootstrapRevisionStore revisions) {
        this.plugins = Objects.requireNonNull(plugins, "plugins");
        this.revisions = Objects.requireNonNull(revisions, "revisions");
    }

    public ResolvedAssignments resolve(String tenantId, long userId, Long departmentId) {
        return new ResolvedAssignments(
            revisions.current(tenantId),
            plugins.findEffectiveAssignments(tenantId, userId, departmentId)
        );
    }

    public record ResolvedAssignments(long revision, List<RuntimePluginAssignment> assignments) {
        public ResolvedAssignments {
            if (revision < 0) throw new IllegalArgumentException("revision 不能为负数");
            assignments = List.copyOf(Objects.requireNonNull(assignments, "assignments"));
        }
    }
}
