CREATE TABLE short_links (
    id TEXT NOT NULL PRIMARY KEY,
    owner_id TEXT,
    destination TEXT,
    name TEXT,
    expires_at INTEGER
);

CREATE INDEX short_links_by_owner ON short_links (owner_id) WHERE owner_id IS NOT NULL;
