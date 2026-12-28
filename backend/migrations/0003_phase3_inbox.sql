-- Soocify OSS Rust Backend — Phase 3 Schema
-- Unified Inbox (Threads & Messages), Leads CRM, Lead Settings & Multi-Provider Email Accounts.
-- Idempotent so it runs cleanly on both fresh installs and existing Soocify databases.

DO $$ BEGIN
    CREATE TYPE inbox_channel_enum AS ENUM (
        'comment', 'dm', 'review', 'email'
    );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE inbox_thread_status_enum AS ENUM (
        'open', 'pending', 'closed'
    );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE inbox_message_direction_enum AS ENUM (
        'inbound', 'outbound'
    );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE inbox_message_status_enum AS ENUM (
        'received', 'sending', 'sent', 'failed'
    );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 1. Connected Email Accounts (IMAP/SMTP & OAuth: Microsoft, Google, Zoho, Yahoo)
CREATE TABLE IF NOT EXISTS inbox_email_accounts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    email_address VARCHAR(320) NOT NULL,
    display_name VARCHAR(200),
    auth_type VARCHAR(32) NOT NULL DEFAULT 'password',
    imap_host VARCHAR(255) NOT NULL DEFAULT '',
    imap_port INTEGER NOT NULL DEFAULT 993,
    imap_secure BOOLEAN NOT NULL DEFAULT true,
    imap_user VARCHAR(320) NOT NULL DEFAULT '',
    imap_password TEXT,
    smtp_host VARCHAR(255) NOT NULL DEFAULT '',
    smtp_port INTEGER NOT NULL DEFAULT 465,
    smtp_secure BOOLEAN NOT NULL DEFAULT true,
    smtp_user VARCHAR(320) NOT NULL DEFAULT '',
    smtp_password TEXT,
    oauth_access_token TEXT,
    oauth_refresh_token TEXT,
    oauth_token_expires_at TIMESTAMPTZ,
    oauth_tenant VARCHAR(64),
    signature TEXT,
    signature_links JSONB NOT NULL DEFAULT '[]'::jsonb,
    import_mode VARCHAR(10) NOT NULL DEFAULT 'replies',
    is_active BOOLEAN NOT NULL DEFAULT true,
    uid_validity VARCHAR(40),
    last_uid BIGINT NOT NULL DEFAULT 0,
    last_synced_at TIMESTAMPTZ,
    sync_started_at TIMESTAMPTZ,
    last_error TEXT,
    created_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    history_import JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_inbox_email_accounts_org_address UNIQUE (organization_id, email_address)
);
CREATE INDEX IF NOT EXISTS idx_inbox_email_accounts_org
    ON inbox_email_accounts (organization_id);

-- 2. Unified Inbox Threads (Comments, DMs, Reviews & Emails)
CREATE TABLE IF NOT EXISTS inbox_threads (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    social_account_id UUID REFERENCES social_accounts(id) ON DELETE CASCADE,
    email_account_id UUID REFERENCES inbox_email_accounts(id) ON DELETE CASCADE,
    platform social_accounts_platform_enum NOT NULL,
    channel inbox_channel_enum NOT NULL,
    external_id VARCHAR(255) NOT NULL,
    participant_external_id VARCHAR(255),
    participant_name VARCHAR(255),
    participant_avatar_url TEXT,
    subject TEXT,
    permalink_url TEXT,
    rating INTEGER,
    status inbox_thread_status_enum NOT NULL DEFAULT 'open',
    unread_count INTEGER NOT NULL DEFAULT 0,
    assigned_to_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    last_message_at TIMESTAMPTZ,
    last_message_preview TEXT,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_inbox_threads_account_external UNIQUE (social_account_id, external_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_inbox_threads_email_external
    ON inbox_threads (email_account_id, external_id)
    WHERE email_account_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_inbox_threads_organization
    ON inbox_threads (organization_id);
CREATE INDEX IF NOT EXISTS idx_inbox_threads_last_message
    ON inbox_threads (organization_id, last_message_at DESC NULLS LAST);
CREATE INDEX IF NOT EXISTS idx_inbox_threads_status
    ON inbox_threads (organization_id, status);
CREATE INDEX IF NOT EXISTS idx_inbox_threads_assigned
    ON inbox_threads (organization_id, assigned_to_user_id)
    WHERE assigned_to_user_id IS NOT NULL;

-- 3. Inbox Messages
CREATE TABLE IF NOT EXISTS inbox_messages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    thread_id UUID NOT NULL REFERENCES inbox_threads(id) ON DELETE CASCADE,
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    external_id VARCHAR(255),
    direction inbox_message_direction_enum NOT NULL,
    author_name VARCHAR(255),
    author_external_id VARCHAR(255),
    text TEXT,
    media_urls JSONB NOT NULL DEFAULT '[]'::jsonb,
    parent_external_id VARCHAR(255),
    status inbox_message_status_enum NOT NULL DEFAULT 'received',
    error_message TEXT,
    sent_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_inbox_messages_thread_external UNIQUE (thread_id, external_id)
);
CREATE INDEX IF NOT EXISTS idx_inbox_messages_thread
    ON inbox_messages (thread_id, sent_at ASC);
CREATE INDEX IF NOT EXISTS idx_inbox_messages_org
    ON inbox_messages (organization_id);

-- 4. Inbox Leads CRM
CREATE TABLE IF NOT EXISTS inbox_leads (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    thread_id UUID REFERENCES inbox_threads(id) ON DELETE SET NULL,
    name VARCHAR(200) NOT NULL,
    email VARCHAR(320),
    phone VARCHAR(40),
    company VARCHAR(200),
    job_title VARCHAR(200),
    linkedin_url VARCHAR(500),
    website VARCHAR(500),
    platform VARCHAR(40),
    channel VARCHAR(20),
    avatar_url VARCHAR(1000),
    status VARCHAR(20) NOT NULL DEFAULT 'new',
    source VARCHAR(10) NOT NULL DEFAULT 'manual',
    value NUMERIC(12, 2),
    currency VARCHAR(3),
    notes TEXT,
    tags TEXT[] NOT NULL DEFAULT '{}',
    assigned_to_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    created_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    last_contact_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_inbox_leads_org_status
    ON inbox_leads (organization_id, status);
CREATE INDEX IF NOT EXISTS idx_inbox_leads_org_created
    ON inbox_leads (organization_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_inbox_leads_thread
    ON inbox_leads (thread_id)
    WHERE thread_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_inbox_leads_email
    ON inbox_leads (organization_id, LOWER(email))
    WHERE email IS NOT NULL;

-- 5. Per-Organization Lead Capture & Pipeline Settings
CREATE TABLE IF NOT EXISTS inbox_lead_settings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL UNIQUE REFERENCES organizations(id) ON DELETE CASCADE,
    auto_capture BOOLEAN NOT NULL DEFAULT true,
    stages JSONB NOT NULL DEFAULT '[]'::jsonb,
    ignored JSONB NOT NULL DEFAULT '[]'::jsonb,
    flows JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
