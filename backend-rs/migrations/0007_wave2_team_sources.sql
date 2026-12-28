-- Soocify OSS Rust Backend — Wave 2 Schema
-- Team Invitations (indexes on organization_members), User Secondary Emails (user_emails),
-- and Content Sources (hashtag_collections, rss_feeds, rss_feed_items).
-- Idempotent so it runs cleanly on both fresh installs and existing Soocify databases.

-- 1. Organization Members — invitation token & expiry indexes (mirrors TypeORM migrations)
CREATE UNIQUE INDEX IF NOT EXISTS idx_organization_members_token
    ON organization_members (invitation_token)
    WHERE invitation_token IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_organization_members_status
    ON organization_members (status);

CREATE INDEX IF NOT EXISTS idx_organization_members_invitation_expiry
    ON organization_members (invitation_expires_at)
    WHERE invitation_token IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_organization_members_invited_email
    ON organization_members (organization_id, LOWER(invited_email))
    WHERE user_id IS NULL AND invited_email IS NOT NULL;

-- 2. User Emails (primary sign-in address + verified secondary contact addresses)
CREATE TABLE IF NOT EXISTS user_emails (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    email VARCHAR(255) NOT NULL,
    is_primary BOOLEAN NOT NULL DEFAULT false,
    is_verified BOOLEAN NOT NULL DEFAULT false,
    verification_token VARCHAR(255),
    verification_expires_at TIMESTAMPTZ,
    verification_sent_at TIMESTAMPTZ,
    verified_at TIMESTAMPTZ,
    label VARCHAR(50),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_user_emails_email
    ON user_emails (LOWER(email));

CREATE UNIQUE INDEX IF NOT EXISTS uq_user_emails_primary
    ON user_emails (user_id)
    WHERE is_primary;

CREATE INDEX IF NOT EXISTS idx_user_emails_user
    ON user_emails (user_id);

CREATE INDEX IF NOT EXISTS idx_user_emails_token
    ON user_emails (verification_token);

-- Idempotent backfill: ensure every existing user has a primary user_emails row.
INSERT INTO user_emails (user_id, email, is_primary, is_verified, verified_at)
SELECT
    u.id,
    LOWER(u.email),
    true,
    COALESCE(u.is_verified, false),
    CASE WHEN COALESCE(u.is_verified, false) THEN u.created_at ELSE NULL END
FROM users u
WHERE u.email IS NOT NULL
  AND NOT EXISTS (
      SELECT 1 FROM user_emails ue WHERE ue.user_id = u.id AND ue.is_primary = true
  )
ON CONFLICT DO NOTHING;

-- 3. Content Sources — Hashtag Collections
CREATE TABLE IF NOT EXISTS hashtag_collections (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    client_id UUID REFERENCES clients(id) ON DELETE CASCADE,
    name VARCHAR(120) NOT NULL,
    hashtags TEXT[] NOT NULL DEFAULT '{}',
    use_count INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_hashtag_collections_organization
    ON hashtag_collections (organization_id);

-- 4. Content Sources — RSS / Atom Feeds
CREATE TABLE IF NOT EXISTS rss_feeds (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    client_id UUID REFERENCES clients(id) ON DELETE CASCADE,
    name VARCHAR(200) NOT NULL,
    url TEXT NOT NULL,
    template TEXT NOT NULL DEFAULT '{title} {link}',
    category_id UUID REFERENCES content_categories(id) ON DELETE SET NULL,
    social_account_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    max_age_days INTEGER NOT NULL DEFAULT 7,
    is_active BOOLEAN NOT NULL DEFAULT true,
    last_fetched_at TIMESTAMPTZ,
    last_error TEXT,
    imported_count INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_rss_feeds_organization
    ON rss_feeds (organization_id);

-- 5. Content Sources — RSS / Atom Feed Items
CREATE TABLE IF NOT EXISTS rss_feed_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    feed_id UUID NOT NULL REFERENCES rss_feeds(id) ON DELETE CASCADE,
    guid VARCHAR(500) NOT NULL,
    title VARCHAR(500),
    link TEXT,
    published_at TIMESTAMPTZ,
    post_id UUID REFERENCES posts(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_rss_feed_items_guid UNIQUE (feed_id, guid)
);

CREATE INDEX IF NOT EXISTS idx_rss_feed_items_feed
    ON rss_feed_items (feed_id);

-- 6. Seed Content Sources permissions and sidebar entry (idempotent)
INSERT INTO permissions (resource, action, name, category, description, is_active)
SELECT v.resource, v.action, v.name, v.category, v.description, true
FROM (VALUES
    ('hashtags', 'read', 'Read Hashtag Sets', 'Content', 'View saved hashtag collections'),
    ('hashtags', 'write', 'Create Hashtag Sets', 'Content', 'Create hashtag collections'),
    ('hashtags', 'update', 'Update Hashtag Sets', 'Content', 'Edit hashtag collections'),
    ('hashtags', 'delete', 'Delete Hashtag Sets', 'Content', 'Delete hashtag collections'),
    ('feeds', 'read', 'Read Feeds', 'Content', 'View RSS feeds and what they imported'),
    ('feeds', 'write', 'Create Feeds', 'Content', 'Connect an RSS feed'),
    ('feeds', 'update', 'Update Feeds', 'Content', 'Edit or refresh a feed'),
    ('feeds', 'delete', 'Delete Feeds', 'Content', 'Disconnect a feed')
) AS v(resource, action, name, category, description)
WHERE NOT EXISTS (
    SELECT 1 FROM permissions p WHERE p.resource = v.resource AND p.action = v.action
);

INSERT INTO sidebar_items (
    label,
    path,
    icon_name,
    sort_order,
    is_visible,
    is_divider,
    allowed_account_types,
    required_permission
)
SELECT
    'Sources',
    '/sources',
    'RssFeed',
    24,
    true,
    false,
    '["platform", "company", "agency", "creator"]'::jsonb,
    'feeds:read'
WHERE NOT EXISTS (
    SELECT 1 FROM sidebar_items WHERE path = '/sources'
);
