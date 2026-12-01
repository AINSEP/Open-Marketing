-- Preserve orphaned bindings for diagnostics. NULL cannot match a plugin-qualified lookup.
CREATE TABLE workspace_account_binding_qualified (
  id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  connection_id TEXT NOT NULL,
  external_account_id TEXT NOT NULL,
  plugin_id TEXT,
  PRIMARY KEY (owner_id, workspace_id, id),
  UNIQUE (owner_id, workspace_id, external_account_id, plugin_id),
  FOREIGN KEY (owner_id, workspace_id, connection_id)
    REFERENCES workspace_connection_scope (owner_id, workspace_id, connection_id)
);

INSERT INTO workspace_account_binding_qualified (id, owner_id, workspace_id, connection_id, external_account_id, plugin_id)
SELECT binding.id, binding.owner_id, binding.workspace_id, binding.connection_id, binding.external_account_id, credential.plugin_id
FROM workspace_account_binding AS binding
LEFT JOIN om_credential_connection AS credential
  ON credential.owner_id = binding.owner_id AND credential.workspace_id = binding.workspace_id
  AND credential.connection_id = binding.connection_id;

DROP TABLE workspace_account_binding;
ALTER TABLE workspace_account_binding_qualified RENAME TO workspace_account_binding;
