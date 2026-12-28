-- Soocify OSS Rust Backend — Phase 4 Schema
-- Analytics Snapshots, Competitors, Competitor Snapshots & Posts, and Notification Devices.
-- Idempotent so it runs cleanly on both fresh installs and existing Soocify databases.
-- (Note: `in_app_notifications` already exists in `0001_init.sql`.)

-- 1. Account Snapshots (daily follower & engagement history per social account)
CREATE TABLE IF NOT EXISTS account_snapshots (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    social_account_id UUID NOT NULL REFERENCES social_accounts(id) ON DELETE CASCADE,
    snapshot_date DATE NOT NULL,
    followers INTEGER NOT NULL DEFAULT 0,
    following INTEGER NOT NULL DEFAULT 0,
    posts_count INTEGER NOT NULL DEFAULT 0,
    impressions BIGINT NOT NULL DEFAULT 0,
    reach BIGINT NOT NULL DEFAULT 0,
    engagements BIGINT NOT NULL DEFAULT 0,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_account_snapshots_account_date UNIQUE (social_account_id, snapshot_date)
);
CREATE INDEX IF NOT EXISTS idx_account_snapshots_org_date
    ON account_snapshots (organization_id, snapshot_date DESC);
CREATE INDEX IF NOT EXISTS idx_account_snapshots_account_date
    ON account_snapshots (social_account_id, snapshot_date DESC);

-- 2. Competitor Accounts (public accounts tracked for benchmarking)
CREATE TABLE IF NOT EXISTS competitor_accounts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    client_id UUID REFERENCES clients(id) ON DELETE CASCADE,
    platform VARCHAR(50) NOT NULL,
    handle VARCHAR(255) NOT NULL,
    display_name VARCHAR(255),
    profile_url TEXT,
    avatar_url TEXT,
    follower_count INTEGER NOT NULL DEFAULT 0,
    following_count INTEGER NOT NULL DEFAULT 0,
    posts_count INTEGER NOT NULL DEFAULT 0,
    engagement_rate NUMERIC(8, 4) NOT NULL DEFAULT 0,
    is_active BOOLEAN NOT NULL DEFAULT true,
    last_synced_at TIMESTAMPTZ,
    last_sync_error TEXT,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_competitor_accounts_org
    ON competitor_accounts (organization_id);
CREATE INDEX IF NOT EXISTS idx_competitor_accounts_client
    ON competitor_accounts (client_id);
CREATE INDEX IF NOT EXISTS idx_competitor_accounts_platform
    ON competitor_accounts (organization_id, platform);
CREATE UNIQUE INDEX IF NOT EXISTS uq_competitor_accounts_org_platform_handle
    ON competitor_accounts (organization_id, platform, LOWER(handle))
    WHERE client_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_competitor_accounts_org_client_platform_handle
    ON competitor_accounts (organization_id, client_id, platform, LOWER(handle))
    WHERE client_id IS NOT NULL;

-- 3. Competitor Snapshots (daily benchmark snapshots per competitor)
CREATE TABLE IF NOT EXISTS competitor_snapshots (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    competitor_id UUID NOT NULL REFERENCES competitor_accounts(id) ON DELETE CASCADE,
    snapshot_date DATE NOT NULL,
    follower_count INTEGER NOT NULL DEFAULT 0,
    posts_count INTEGER NOT NULL DEFAULT 0,
    engagement_rate NUMERIC(8, 4) NOT NULL DEFAULT 0,
    avg_likes NUMERIC(12, 2) NOT NULL DEFAULT 0,
    avg_comments NUMERIC(12, 2) NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_competitor_snapshots_competitor_date UNIQUE (competitor_id, snapshot_date)
);
CREATE INDEX IF NOT EXISTS idx_competitor_snapshots_competitor_date
    ON competitor_snapshots (competitor_id, snapshot_date DESC);

-- 4. Competitor Posts (public posts captured for tracked competitors)
CREATE TABLE IF NOT EXISTS competitor_posts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    competitor_id UUID NOT NULL REFERENCES competitor_accounts(id) ON DELETE CASCADE,
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    external_id VARCHAR(255) NOT NULL,
    caption TEXT,
    permalink TEXT,
    media_url TEXT,
    likes INTEGER NOT NULL DEFAULT 0,
    comments INTEGER NOT NULL DEFAULT 0,
    shares INTEGER NOT NULL DEFAULT 0,
    views BIGINT NOT NULL DEFAULT 0,
    published_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_competitor_posts_competitor_external UNIQUE (competitor_id, external_id)
);
CREATE INDEX IF NOT EXISTS idx_competitor_posts_competitor_published
    ON competitor_posts (competitor_id, published_at DESC);
CREATE INDEX IF NOT EXISTS idx_competitor_posts_org
    ON competitor_posts (organization_id);

-- 5. Notification Devices (Web Push / FCM device registrations per user)
CREATE TABLE IF NOT EXISTS notification_devices (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    endpoint TEXT NOT NULL,
    platform VARCHAR(50) NOT NULL DEFAULT 'web',
    keys JSONB NOT NULL DEFAULT '{}'::jsonb,
    device_name VARCHAR(120),
    app_version VARCHAR(32),
    is_active BOOLEAN NOT NULL DEFAULT true,
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_notification_devices_user_endpoint UNIQUE (user_id, endpoint)
);
CREATE INDEX IF NOT EXISTS idx_notification_devices_user
    ON notification_devices (user_id);
CREATE INDEX IF NOT EXISTS idx_notification_devices_org
    ON notification_devices (organization_id);
