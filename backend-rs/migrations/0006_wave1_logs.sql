-- Soocify OSS Rust Backend — Wave 1 Logs & Activity Schema
-- Channel Sync Logs, Notification Logs, User Activities, and Email Logs.
-- Idempotent so it runs cleanly on both fresh installs and existing Soocify databases.

-- 1. Channel Sync Logs (matches TypeORM ChannelSyncLog entity)
CREATE TABLE IF NOT EXISTS channel_sync_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    social_account_id UUID REFERENCES social_accounts(id) ON DELETE SET NULL,
    platform VARCHAR(40) NOT NULL,
    operation VARCHAR(24) NOT NULL,
    channel VARCHAR(24),
    status VARCHAR(16) NOT NULL,
    items INTEGER NOT NULL DEFAULT 0,
    error_message TEXT,
    error_code VARCHAR(40),
    error_subcode VARCHAR(40),
    trigger VARCHAR(16) NOT NULL DEFAULT 'system',
    triggered_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    duration_ms INTEGER
);
CREATE INDEX IF NOT EXISTS idx_channel_sync_logs_org_time
    ON channel_sync_logs (organization_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_channel_sync_logs_account_time
    ON channel_sync_logs (social_account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_channel_sync_logs_failures
    ON channel_sync_logs (organization_id, created_at DESC)
    WHERE status = 'failed';

-- 2. Notification Logs (matches TypeORM NotificationLog entity)
CREATE TABLE IF NOT EXISTS notification_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    organization_id UUID REFERENCES organizations(id) ON DELETE CASCADE,
    user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    recipient VARCHAR(320) NOT NULL,
    type VARCHAR(64) NOT NULL,
    subject VARCHAR(500),
    related_type VARCHAR(40),
    related_id UUID,
    occurrence_at TIMESTAMPTZ,
    status VARCHAR(16) NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 1,
    error_message TEXT,
    sent_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_notification_logs_once
    ON notification_logs (type, related_id, occurrence_at, recipient)
    WHERE status = 'sent';
CREATE INDEX IF NOT EXISTS idx_notification_logs_org_time
    ON notification_logs (organization_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notification_logs_failed
    ON notification_logs (created_at DESC)
    WHERE status = 'failed';

-- 3. User Activities (matches TypeORM UserActivity entity)
CREATE TABLE IF NOT EXISTS user_activities (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    organization_id UUID,
    method VARCHAR(10) NOT NULL,
    path VARCHAR(200) NOT NULL,
    action VARCHAR(220) NOT NULL,
    entity_type VARCHAR(60),
    entity_id VARCHAR(100),
    status_code INTEGER,
    ip_address INET,
    user_agent VARCHAR(300),
    details JSONB
);
ALTER TABLE user_activities ADD COLUMN IF NOT EXISTS organization_id UUID;
CREATE INDEX IF NOT EXISTS idx_user_activities_user_created
    ON user_activities (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_activities_org_created
    ON user_activities (organization_id, created_at DESC);

-- 4. Email Logs (matches TypeORM EmailLog entity)
CREATE TABLE IF NOT EXISTS email_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    organization_id UUID REFERENCES organizations(id) ON DELETE SET NULL,
    user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    recipient VARCHAR(320) NOT NULL,
    subject VARCHAR(500),
    template VARCHAR(100),
    category VARCHAR(40) NOT NULL DEFAULT 'transactional',
    status VARCHAR(16) NOT NULL DEFAULT 'sent',
    error_message TEXT,
    sent_at TIMESTAMPTZ,
    body_html TEXT,
    opened_at TIMESTAMPTZ,
    last_opened_at TIMESTAMPTZ,
    open_count INTEGER NOT NULL DEFAULT 0,
    opened_user_agent VARCHAR(500),
    related_type VARCHAR(40),
    related_id UUID,
    metadata JSONB DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_email_logs_created
    ON email_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_email_logs_recipient
    ON email_logs (LOWER(recipient));
CREATE INDEX IF NOT EXISTS idx_email_logs_organization
    ON email_logs (organization_id);
CREATE INDEX IF NOT EXISTS idx_email_logs_template
    ON email_logs (template);
CREATE INDEX IF NOT EXISTS idx_email_logs_status
    ON email_logs (status);
CREATE INDEX IF NOT EXISTS idx_email_logs_related
    ON email_logs (related_type, related_id);
