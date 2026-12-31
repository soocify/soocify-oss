-- Ad network connections, spend limits and the ad action log.
-- Same tables and columns as soocify-backend (NestJS), so a database can move
-- between the two backends.

-- A workspace's sign-in to an ad platform (LinkedIn, TikTok, Google, ...).
-- Separate from social_accounts: advertising needs different permissions and,
-- on most platforms, a different developer app. Tokens are stored encrypted.
CREATE TABLE IF NOT EXISTS ad_connections (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    platform VARCHAR(20) NOT NULL,
    access_token TEXT NOT NULL,
    refresh_token TEXT,
    token_expires_at TIMESTAMPTZ,
    label VARCHAR(160),
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    connected_by_id UUID,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_ad_connections_org_platform
    ON ad_connections (organization_id, platform);

-- Spend limits per workspace. NULL limits mean "no limit".
CREATE TABLE IF NOT EXISTS ads_settings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL UNIQUE REFERENCES organizations(id) ON DELETE CASCADE,
    currency VARCHAR(3),
    daily_limit NUMERIC(14, 2),
    monthly_limit NUMERIC(14, 2),
    max_campaign_daily_budget NUMERIC(14, 2),
    ai_may_launch BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Everything done to an ad through Soocify: who, what, how much, and whether
-- it went through, was blocked by a limit, or failed at the platform.
CREATE TABLE IF NOT EXISTS ad_actions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    platform VARCHAR(20) NOT NULL,
    action VARCHAR(40) NOT NULL,
    ad_account_id VARCHAR(64),
    object_id VARCHAR(64),
    amount NUMERIC(14, 2),
    currency VARCHAR(3),
    actor_type VARCHAR(10) NOT NULL,
    actor_id UUID,
    actor_label VARCHAR(160),
    outcome VARCHAR(10) NOT NULL,
    message TEXT,
    detail JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_ad_actions_org_created
    ON ad_actions (organization_id, created_at DESC);
