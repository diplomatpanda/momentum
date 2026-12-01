-- A restore generation is distinct from the feed epoch.  The epoch expires
-- cursors; this opaque generation fences queued writes created before a
-- verified restore.  It stays nullable until the first restore so clients
-- upgraded in place remain compatible with existing workspaces.
ALTER TABLE offline_sync_state
  ADD COLUMN IF NOT EXISTS restore_generation UUID;
