-- Preserve the immutable edit and source references until the completed movie is verified in Drive.
ALTER TABLE clips ADD COLUMN kind TEXT NOT NULL DEFAULT 'source';
ALTER TABLE clips ADD COLUMN content_md5 TEXT;
CREATE TABLE playlist_archives (
 id TEXT PRIMARY KEY, playlist_id TEXT NOT NULL, version INTEGER NOT NULL, title TEXT NOT NULL,
 draft TEXT NOT NULL, duration REAL NOT NULL, status TEXT NOT NULL DEFAULT 'queued',
 created INTEGER NOT NULL, updated INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
 retry_at INTEGER NOT NULL DEFAULT 0, lease_until INTEGER NOT NULL DEFAULT 0,
 attempt TEXT, token_hash TEXT, upload_id TEXT, r2_key TEXT, bytes INTEGER, md5 TEXT,
 output_clip_id TEXT REFERENCES clips(id), error TEXT,
 UNIQUE(playlist_id,version)
);
CREATE TABLE archive_sources (job_id TEXT NOT NULL REFERENCES playlist_archives(id), clip_id TEXT NOT NULL REFERENCES clips(id) ON DELETE CASCADE, r2_key TEXT NOT NULL, PRIMARY KEY(job_id,clip_id));
CREATE TABLE archive_frames (job_id TEXT NOT NULL REFERENCES playlist_archives(id), frame_id TEXT NOT NULL REFERENCES frames(id) ON DELETE CASCADE, r2_key TEXT NOT NULL, PRIMARY KEY(job_id,frame_id));
CREATE TABLE archive_parts (job_id TEXT NOT NULL REFERENCES playlist_archives(id), attempt TEXT NOT NULL, part INTEGER NOT NULL, etag TEXT NOT NULL, bytes INTEGER NOT NULL, PRIMARY KEY(job_id,attempt,part));
CREATE INDEX playlist_archives_pending ON playlist_archives(status,retry_at,lease_until);
UPDATE config SET value='6' WHERE key='retention_days' AND value='7';
UPDATE clips SET archive_at=created+6*86400000 WHERE kind='source' AND retention_days IS NULL AND status='ready';
ALTER TABLE clips ADD COLUMN manual_archive INTEGER NOT NULL DEFAULT 0;
