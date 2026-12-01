-- Receipt commits with the domain write. Do not replay queued operations after a lost response.
CREATE TABLE offline_operation_receipts (
  owner_key text NOT NULL DEFAULT 'local' CHECK (owner_key = 'local'),
  request_id uuid NOT NULL,
  operation_hash text NOT NULL CHECK (operation_hash ~ '^[0-9a-f]{64}$'),
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_key, request_id)
);
