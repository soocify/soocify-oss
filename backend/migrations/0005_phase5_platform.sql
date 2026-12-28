-- Soocify OSS Rust Backend — Phase 5 Schema
-- AI Studio (Profiles, Templates, Generations), Ads (Accounts, Campaigns),
-- Developer Platform (API Keys, Webhooks).
-- Idempotent so it runs cleanly on both fresh installs and existing Soocify databases.

-- 1. AI Content Profiles (brand voice per org, optional client or social account)
CREATE TABLE IF NOT EXISTS ai_content_profiles (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    client_id UUID REFERENCES clients(id) ON DELETE CASCADE,
    social_account_id UUID REFERENCES social_accounts(id) ON DELETE CASCADE,
    industry VARCHAR(120),
    website_url TEXT,
    brand_voice TEXT,
    audience TEXT,
    default_cta TEXT,
    banned_words TEXT[] NOT NULL DEFAULT '{}',
    languages TEXT[] NOT NULL DEFAULT ARRAY['en']::text[],
    emoji_policy VARCHAR(20) NOT NULL DEFAULT 'sparing',
    extra_context TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_ai_content_profiles_org ON ai_content_profiles (organization_id);
CREATE INDEX IF NOT EXISTS idx_ai_content_profiles_org_client ON ai_content_profiles (organization_id, client_id);
CREATE INDEX IF NOT EXISTS idx_ai_content_profiles_org_account ON ai_content_profiles (organization_id, social_account_id);

-- 2. AI Prompt Templates
CREATE TABLE IF NOT EXISTS ai_templates (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    name VARCHAR(255) NOT NULL,
    description TEXT,
    modality VARCHAR(32) NOT NULL DEFAULT 'text',
    prompt_template TEXT NOT NULL,
    variables JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_by_id UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_ai_templates_org ON ai_templates (organization_id);

-- 3. AI Generations History & Usage
CREATE TABLE IF NOT EXISTS ai_generations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    modality VARCHAR(32) NOT NULL DEFAULT 'text',
    status VARCHAR(32) NOT NULL DEFAULT 'pending',
    prompt TEXT NOT NULL,
    platform VARCHAR(64),
    model VARCHAR(128),
    outputs JSONB NOT NULL DEFAULT '[]'::jsonb,
    credits_spent INTEGER NOT NULL DEFAULT 0,
    cost_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
    duration_ms INTEGER,
    params JSONB NOT NULL DEFAULT '{}'::jsonb,
    error_message TEXT,
    finished_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_ai_generations_org_created ON ai_generations (organization_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_generations_org_status ON ai_generations (organization_id, status);

-- 4. Ad Accounts
CREATE TABLE IF NOT EXISTS ad_accounts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    client_id UUID REFERENCES clients(id) ON DELETE SET NULL,
    platform VARCHAR(40) NOT NULL,
    external_account_id VARCHAR(255) NOT NULL,
    name VARCHAR(255) NOT NULL,
    currency VARCHAR(16) NOT NULL DEFAULT 'USD',
    status VARCHAR(32) NOT NULL DEFAULT 'active',
    access_token TEXT,
    refresh_token TEXT,
    daily_spend_limit NUMERIC(12, 2),
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_ad_accounts_org_platform_ext UNIQUE (organization_id, platform, external_account_id)
);
CREATE INDEX IF NOT EXISTS idx_ad_accounts_org ON ad_accounts (organization_id);
CREATE INDEX IF NOT EXISTS idx_ad_accounts_platform ON ad_accounts (organization_id, platform);

-- 5. Ad Campaigns
CREATE TABLE IF NOT EXISTS ad_campaigns (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    ad_account_id UUID NOT NULL REFERENCES ad_accounts(id) ON DELETE CASCADE,
    external_campaign_id VARCHAR(255),
    name VARCHAR(255) NOT NULL,
    objective VARCHAR(100) NOT NULL DEFAULT 'AWARENESS',
    status VARCHAR(32) NOT NULL DEFAULT 'paused',
    daily_budget NUMERIC(12, 2),
    lifetime_budget NUMERIC(12, 2),
    currency VARCHAR(16) NOT NULL DEFAULT 'USD',
    start_time TIMESTAMPTZ,
    end_time TIMESTAMPTZ,
    metrics JSONB NOT NULL DEFAULT '{}'::jsonb,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_ad_campaigns_org ON ad_campaigns (organization_id);
CREATE INDEX IF NOT EXISTS idx_ad_campaigns_account ON ad_campaigns (ad_account_id);
CREATE INDEX IF NOT EXISTS idx_ad_campaigns_status ON ad_campaigns (organization_id, status);

-- 6. Developer API Keys (SHA-256 hashed; plaintext shown only once on creation)
CREATE TABLE IF NOT EXISTS api_keys (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    created_by_id UUID REFERENCES users(id) ON DELETE SET NULL,
    name VARCHAR(255) NOT NULL,
    key_prefix VARCHAR(32) NOT NULL,
    key_hash VARCHAR(128) NOT NULL UNIQUE,
    scopes TEXT[] NOT NULL DEFAULT ARRAY['posts:read']::text[],
    last_used_at TIMESTAMPTZ,
    expires_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_api_keys_org ON api_keys (organization_id);
CREATE INDEX IF NOT EXISTS idx_api_keys_hash ON api_keys (key_hash);

-- 7. Developer Webhooks
CREATE TABLE IF NOT EXISTS webhooks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    created_by_id UUID REFERENCES users(id) ON DELETE SET NULL,
    url TEXT NOT NULL,
    description TEXT,
    secret VARCHAR(128) NOT NULL,
    events TEXT[] NOT NULL DEFAULT ARRAY['*']::text[],
    is_active BOOLEAN NOT NULL DEFAULT true,
    last_triggered_at TIMESTAMPTZ,
    last_status_code INTEGER,
    failure_count INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_webhooks_org ON webhooks (organization_id);
CREATE INDEX IF NOT EXISTS idx_webhooks_active ON webhooks (organization_id, is_active);
