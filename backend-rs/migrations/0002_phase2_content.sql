-- Soocify OSS Rust Backend — Phase 2 Schema
-- Clients, Social Accounts, Social Sets, Content Categories, Posts, Schedules, Content Plans, Links & Media.

DO $$ BEGIN
    CREATE TYPE social_accounts_platform_enum AS ENUM (
        'facebook', 'instagram', 'twitter', 'tiktok', 'linkedin', 'youtube',
        'threads', 'bluesky', 'mastodon', 'pinterest', 'google_business',
        'whatsapp', 'discord', 'email'
    );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE posts_content_type_enum AS ENUM (
        'text', 'image', 'video', 'carousel', 'story', 'reel'
    );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE posts_status_enum AS ENUM (
        'draft', 'pending_approval', 'approved', 'rejected', 'scheduled',
        'published', 'failed', 'partially_published', 'archived'
    );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE post_platforms_publish_status_enum AS ENUM (
        'pending', 'publishing', 'published', 'failed'
    );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE post_schedules_frequency_enum AS ENUM (
        'once', 'daily', 'weekly', 'monthly', 'custom'
    );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 1. Clients (Agency sub-clients)
CREATE TABLE IF NOT EXISTS clients (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    name VARCHAR(255) NOT NULL,
    slug VARCHAR(255) NOT NULL UNIQUE,
    email VARCHAR(255),
    phone VARCHAR(50),
    company_name VARCHAR(255),
    industry VARCHAR(100),
    website TEXT,
    logo_url TEXT,
    address TEXT,
    city VARCHAR(100),
    state VARCHAR(100),
    zip_code VARCHAR(20),
    country VARCHAR(100),
    pan_or_vat_number VARCHAR(100),
    is_active BOOLEAN NOT NULL DEFAULT true,
    notes TEXT,
    metadata JSONB DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_clients_organization ON clients (organization_id);
CREATE INDEX IF NOT EXISTS idx_clients_slug ON clients (slug);

-- 2. Social Accounts
CREATE TABLE IF NOT EXISTS social_accounts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    client_id UUID REFERENCES clients(id) ON DELETE SET NULL,
    platform social_accounts_platform_enum NOT NULL,
    account_name VARCHAR(255) NOT NULL,
    account_id VARCHAR(255) NOT NULL,
    access_token TEXT,
    refresh_token TEXT,
    token_expires_at TIMESTAMPTZ,
    profile_image_url TEXT,
    follower_count INTEGER NOT NULL DEFAULT 0,
    is_active BOOLEAN NOT NULL DEFAULT true,
    last_synced_at TIMESTAMPTZ,
    metadata JSONB DEFAULT '{}'::jsonb,
    needs_reconnect BOOLEAN NOT NULL DEFAULT false,
    reconnect_reason TEXT,
    reconnect_since TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_social_accounts_org_platform_account UNIQUE (organization_id, platform, account_id)
);
CREATE INDEX IF NOT EXISTS idx_social_accounts_organization ON social_accounts (organization_id);
CREATE INDEX IF NOT EXISTS idx_social_accounts_client ON social_accounts (client_id);
CREATE INDEX IF NOT EXISTS idx_social_accounts_platform ON social_accounts (platform);

-- 3. Social Sets (saved account groups for composer)
CREATE TABLE IF NOT EXISTS social_sets (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    client_id UUID REFERENCES clients(id) ON DELETE CASCADE,
    name VARCHAR(80) NOT NULL,
    color VARCHAR(20) NOT NULL DEFAULT '#F97316',
    emoji VARCHAR(8),
    account_ids UUID[] NOT NULL DEFAULT '{}',
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_by_id UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_social_sets_org ON social_sets (organization_id);

-- 4. Content Categories & Queue Time Slots
CREATE TABLE IF NOT EXISTS content_categories (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    client_id UUID REFERENCES clients(id) ON DELETE CASCADE,
    name VARCHAR(120) NOT NULL,
    description TEXT,
    color VARCHAR(20) NOT NULL DEFAULT '#1976d2',
    recycle BOOLEAN NOT NULL DEFAULT false,
    is_active BOOLEAN NOT NULL DEFAULT true,
    sort_order INTEGER NOT NULL DEFAULT 0,
    hashtag_collection_id UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_content_categories_organization ON content_categories (organization_id);

CREATE TABLE IF NOT EXISTS category_time_slots (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    category_id UUID NOT NULL REFERENCES content_categories(id) ON DELETE CASCADE,
    day_of_week INTEGER NOT NULL,
    time_of_day VARCHAR(5) NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT true,
    last_filled_for TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_category_time_slots_slot UNIQUE (category_id, day_of_week, time_of_day)
);
CREATE INDEX IF NOT EXISTS idx_category_time_slots_category ON category_time_slots (category_id);

-- 5. Posts, Post Platforms & Post Schedules
CREATE TABLE IF NOT EXISTS posts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    client_id UUID REFERENCES clients(id) ON DELETE SET NULL,
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    engagement_id UUID,
    title VARCHAR(500),
    content TEXT,
    content_type posts_content_type_enum NOT NULL DEFAULT 'text',
    media_urls TEXT[],
    hashtags TEXT[],
    mentions TEXT[],
    link_url TEXT,
    status posts_status_enum NOT NULL DEFAULT 'draft',
    is_template BOOLEAN NOT NULL DEFAULT false,
    template_name VARCHAR(255),
    category_id UUID REFERENCES content_categories(id) ON DELETE SET NULL,
    queued_at TIMESTAMPTZ,
    expires_at TIMESTAMPTZ,
    publish_count INTEGER NOT NULL DEFAULT 0,
    last_published_at TIMESTAMPTZ,
    first_comment TEXT,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_posts_organization ON posts (organization_id);
CREATE INDEX IF NOT EXISTS idx_posts_client ON posts (client_id);
CREATE INDEX IF NOT EXISTS idx_posts_status ON posts (status);
CREATE INDEX IF NOT EXISTS idx_posts_created_by ON posts (created_by);
CREATE INDEX IF NOT EXISTS idx_posts_created_at ON posts (created_at);

CREATE TABLE IF NOT EXISTS post_platforms (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    post_id UUID NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    social_account_id UUID REFERENCES social_accounts(id) ON DELETE SET NULL,
    platform_specific_content TEXT,
    character_limit INTEGER,
    is_enabled BOOLEAN NOT NULL DEFAULT true,
    platform_post_id VARCHAR(255),
    published_at TIMESTAMPTZ,
    publish_status post_platforms_publish_status_enum,
    error_message TEXT,
    published_url TEXT,
    last_attempt_at TIMESTAMPTZ,
    retry_count INTEGER NOT NULL DEFAULT 0,
    analytics JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_post_platforms_post_account UNIQUE (post_id, social_account_id)
);
CREATE INDEX IF NOT EXISTS idx_post_platforms_post ON post_platforms (post_id);
CREATE INDEX IF NOT EXISTS idx_post_platforms_account ON post_platforms (social_account_id);

CREATE TABLE IF NOT EXISTS post_schedules (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    post_id UUID NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    scheduled_for TIMESTAMPTZ NOT NULL,
    timezone VARCHAR(50) NOT NULL DEFAULT 'UTC',
    frequency post_schedules_frequency_enum NOT NULL DEFAULT 'once',
    frequency_details JSONB NOT NULL DEFAULT '{}'::jsonb,
    end_date DATE,
    is_active BOOLEAN NOT NULL DEFAULT true,
    last_run_at TIMESTAMPTZ,
    next_run_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_post_schedules_post ON post_schedules (post_id);
CREATE INDEX IF NOT EXISTS idx_post_schedules_scheduled ON post_schedules (scheduled_for);
CREATE INDEX IF NOT EXISTS idx_post_schedules_next_run ON post_schedules (next_run_at);

-- 6. Content Plans
CREATE TABLE IF NOT EXISTS content_plans (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    client_id UUID REFERENCES clients(id) ON DELETE SET NULL,
    created_by_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    planned_date TIMESTAMPTZ NOT NULL,
    title VARCHAR(255),
    description TEXT,
    platforms JSONB NOT NULL DEFAULT '[]'::jsonb,
    is_fulfilled BOOLEAN NOT NULL DEFAULT false,
    fulfilled_by_post_id UUID REFERENCES posts(id) ON DELETE SET NULL,
    fulfilled_at TIMESTAMPTZ,
    timezone VARCHAR(50) NOT NULL DEFAULT 'UTC',
    frequency post_schedules_frequency_enum NOT NULL DEFAULT 'once',
    frequency_details JSONB NOT NULL DEFAULT '{}'::jsonb,
    end_date DATE,
    is_active BOOLEAN NOT NULL DEFAULT true,
    day_before_reminder_sent BOOLEAN NOT NULL DEFAULT false,
    day_before_reminder_sent_at TIMESTAMPTZ,
    two_hour_reminders_sent JSONB NOT NULL DEFAULT '[]'::jsonb,
    last_reminder_sent_at TIMESTAMPTZ,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_content_plans_organization ON content_plans (organization_id);
CREATE INDEX IF NOT EXISTS idx_content_plans_client ON content_plans (client_id);
CREATE INDEX IF NOT EXISTS idx_content_plans_planned_date ON content_plans (planned_date);
CREATE INDEX IF NOT EXISTS idx_content_plans_fulfilled ON content_plans (is_fulfilled);

-- 7. Short Links & Link Settings
CREATE TABLE IF NOT EXISTS short_links (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    code VARCHAR(32) NOT NULL UNIQUE,
    target_url TEXT NOT NULL,
    original_url TEXT,
    post_id UUID,
    label VARCHAR(255),
    click_count INTEGER NOT NULL DEFAULT 0,
    last_clicked_at TIMESTAMPTZ,
    is_active BOOLEAN NOT NULL DEFAULT true,
    created_by_id UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_short_links_organization ON short_links (organization_id);

CREATE TABLE IF NOT EXISTS link_settings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL UNIQUE REFERENCES organizations(id) ON DELETE CASCADE,
    auto_shorten BOOLEAN NOT NULL DEFAULT false,
    auto_utm BOOLEAN NOT NULL DEFAULT false,
    utm_source VARCHAR(120),
    utm_medium VARCHAR(120),
    utm_campaign VARCHAR(120),
    utm_content VARCHAR(120),
    utm_term VARCHAR(120),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 8. Media Assets
CREATE TABLE IF NOT EXISTS media_assets (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    storage_key VARCHAR(512) NOT NULL UNIQUE,
    url TEXT NOT NULL,
    size_bytes BIGINT NOT NULL DEFAULT 0,
    mime_type VARCHAR(120),
    source VARCHAR(30) NOT NULL DEFAULT 'upload',
    created_by_id UUID,
    name VARCHAR(255),
    collection VARCHAR(80),
    tags TEXT[] NOT NULL DEFAULT '{}',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_media_assets_organization ON media_assets (organization_id);
