-- A physical installation keeps its UUID. Enrollment, revocation and remote identity
-- belong to a particular member. Existing device IDs and references stay intact.
alter table ent_device
    drop constraint uq_ent_device_installation,
    add constraint uq_ent_device_account unique (tenant_id, installation_id, user_id);
