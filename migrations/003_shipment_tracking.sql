-- Post-draw shipment tracking.
-- A giver can submit exactly one current tracking number for their assignment;
-- the recipient can read that tracking number and its courier progress without
-- learning who the giver is. Progress snapshots are cached here so the
-- third-party tracking API is not called on every page poll.

CREATE TABLE IF NOT EXISTS shipments (
  giver_user_id BIGINT UNSIGNED NOT NULL,
  carrier_code VARCHAR(32) NOT NULL,
  tracking_number VARCHAR(64) NOT NULL,
  submitted_at DATETIME(3) NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  last_synced_at DATETIME(3) NULL,
  progress_state VARCHAR(32) NULL,
  progress_state_label VARCHAR(64) NULL,
  progress_description VARCHAR(600) NULL,
  progress_events LONGTEXT NULL,
  progress_source VARCHAR(32) NULL,
  progress_error VARCHAR(500) NULL,
  PRIMARY KEY (giver_user_id),
  KEY idx_shipments_tracking_number (tracking_number),
  CONSTRAINT fk_shipments_giver FOREIGN KEY (giver_user_id) REFERENCES assignments (giver_user_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
