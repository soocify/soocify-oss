-- Soocify OSS Rust Backend — Baseline PostgreSQL Schema (Phase 1 Core)
-- Idempotent so it runs cleanly on both fresh installs and existing Soocify databases.

CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- Shared enums matching existing TypeORM enum type names
DO $$ BEGIN
    CREATE TYPE users_role_enum AS ENUM (
        'super_admin',
        'admin',
        'manager',
        'content_creator',
        'viewer',
        'client'
    );
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    CREATE TYPE organizations_approval_status_enum AS ENUM (
        'pending',
        'approved',
        'rejected'
    );
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

-- 1. Account Types
CREATE TABLE IF NOT EXISTS account_types (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    key VARCHAR(50) NOT NULL UNIQUE,
    label VARCHAR(100) NOT NULL,
    description TEXT,
    is_active BOOLEAN NOT NULL DEFAULT true,
    is_system BOOLEAN NOT NULL DEFAULT false,
    is_selectable_on_signup BOOLEAN NOT NULL DEFAULT true,
    requires_approval BOOLEAN NOT NULL DEFAULT false,
    allows_clients BOOLEAN NOT NULL DEFAULT false,
    manages_organization BOOLEAN NOT NULL DEFAULT true,
    default_plan_slug VARCHAR(100),
    default_max_clients INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_account_types_active ON account_types (is_active);

-- 2. Organizations
CREATE TABLE IF NOT EXISTS organizations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name VARCHAR(255) NOT NULL,
    slug VARCHAR(255) NOT NULL UNIQUE,
    account_type VARCHAR(50) NOT NULL DEFAULT 'company',
    parent_org_id UUID REFERENCES organizations(id) ON DELETE SET NULL,
    logo_url TEXT,
    description TEXT,
    language VARCHAR(10) DEFAULT 'en',
    website VARCHAR(255),
    company_name VARCHAR(255),
    industry VARCHAR(100),
    company_size VARCHAR(50),
    contact_email VARCHAR(255),
    contact_phone VARCHAR(50),
    vat_number VARCHAR(100),
    pan_number VARCHAR(100),
    billing_address TEXT,
    country VARCHAR(2),
    timezone VARCHAR(50) NOT NULL DEFAULT 'UTC',
    auto_sync_enabled BOOLEAN NOT NULL DEFAULT false,
    auto_sync_times JSONB NOT NULL DEFAULT '[]'::jsonb,
    is_active BOOLEAN NOT NULL DEFAULT true,
    permissions_version INTEGER NOT NULL DEFAULT 0,
    max_clients INTEGER,
    trial_start_date TIMESTAMPTZ,
    trial_end_date TIMESTAMPTZ,
    is_on_trial BOOLEAN NOT NULL DEFAULT false,
    subscription_status VARCHAR(50) DEFAULT 'active',
    selected_plan VARCHAR(100),
    plan_type VARCHAR(50),
    plan_price NUMERIC(10, 2),
    billing_cycle VARCHAR(20),
    stripe_customer_id VARCHAR(255),
    stripe_subscription_id VARCHAR(255),
    subscription_start_date TIMESTAMPTZ,
    subscription_end_date TIMESTAMPTZ,
    referral_code VARCHAR(32) UNIQUE,
    credit_balance NUMERIC(10, 2) NOT NULL DEFAULT 0,
    total_credits_earned NUMERIC(10, 2) NOT NULL DEFAULT 0,
    total_credits_used NUMERIC(10, 2) NOT NULL DEFAULT 0,
    credits_exhausted BOOLEAN NOT NULL DEFAULT false,
    credits_exhausted_at TIMESTAMPTZ,
    settings JSONB NOT NULL DEFAULT '{}'::jsonb,
    approval_status organizations_approval_status_enum NOT NULL DEFAULT 'approved',
    approved_at TIMESTAMPTZ,
    approved_by_id UUID,
    rejection_reason TEXT,
    privacy_policy_accepted_at TIMESTAMPTZ,
    privacy_policy_version VARCHAR(255),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_organizations_parent ON organizations (parent_org_id);
CREATE INDEX IF NOT EXISTS idx_organizations_slug ON organizations (slug);

-- 3. Organization Branding
CREATE TABLE IF NOT EXISTS organization_branding (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL UNIQUE REFERENCES organizations(id) ON DELETE CASCADE,
    product_name VARCHAR(120),
    logo_url TEXT,
    primary_color VARCHAR(20),
    accent_color VARCHAR(20),
    email_from_name VARCHAR(120),
    email_from_address VARCHAR(255),
    email_domain_verified BOOLEAN NOT NULL DEFAULT false,
    email_footer TEXT,
    custom_domain VARCHAR(255),
    custom_domain_verified BOOLEAN NOT NULL DEFAULT false,
    hide_platform_branding BOOLEAN NOT NULL DEFAULT false,
    video_logo_url TEXT,
    video_logo_position VARCHAR(12) NOT NULL DEFAULT 'none',
    video_logo_opacity INTEGER NOT NULL DEFAULT 85,
    video_font VARCHAR(32),
    video_text_color VARCHAR(20),
    video_caption_background VARCHAR(20),
    video_cta VARCHAR(120),
    video_outro_enabled BOOLEAN NOT NULL DEFAULT false,
    video_outro_seconds NUMERIC(4, 1) NOT NULL DEFAULT 2.0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. Users
CREATE TABLE IF NOT EXISTS users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    email VARCHAR(255) NOT NULL UNIQUE,
    password_hash VARCHAR(255) NOT NULL,
    first_name VARCHAR(100) NOT NULL,
    last_name VARCHAR(100) NOT NULL,
    avatar_url TEXT,
    is_active BOOLEAN NOT NULL DEFAULT true,
    permissions_version INTEGER NOT NULL DEFAULT 0,
    is_verified BOOLEAN NOT NULL DEFAULT false,
    verification_token VARCHAR(255),
    reset_token VARCHAR(255),
    reset_token_expires TIMESTAMPTZ,
    last_login_at TIMESTAMPTZ,
    two_factor_enabled BOOLEAN NOT NULL DEFAULT false,
    two_factor_secret TEXT,
    two_factor_recovery_codes JSONB,
    session_timeout_minutes INTEGER NOT NULL DEFAULT 30,
    notification_preferences JSONB,
    must_change_password BOOLEAN NOT NULL DEFAULT false,
    invitation_expires_at TIMESTAMPTZ,
    is_deleted BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_users_organization ON users (organization_id);
CREATE INDEX IF NOT EXISTS idx_users_email ON users (email);

-- 5. User Sessions
CREATE TABLE IF NOT EXISTS user_sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token TEXT NOT NULL UNIQUE,
    refresh_token TEXT UNIQUE,
    ip_address INET,
    user_agent TEXT,
    expires_at TIMESTAMPTZ NOT NULL,
    last_active_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions (user_id);
CREATE INDEX IF NOT EXISTS idx_user_sessions_token ON user_sessions (token);

-- 6. Roles (system templates have organization_id IS NULL; org roles copy templates)
CREATE TABLE IF NOT EXISTS roles (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID REFERENCES organizations(id) ON DELETE CASCADE,
    name VARCHAR(100) NOT NULL,
    slug VARCHAR(100) NOT NULL,
    description TEXT,
    base_role users_role_enum NOT NULL DEFAULT 'viewer',
    is_system BOOLEAN NOT NULL DEFAULT false,
    is_default BOOLEAN NOT NULL DEFAULT false,
    sort_order INTEGER NOT NULL DEFAULT 0,
    applies_to_account_types JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_roles_org ON roles (organization_id);

-- 7. Organization Members
CREATE TABLE IF NOT EXISTS organization_members (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES users(id) ON DELETE CASCADE,
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    role users_role_enum NOT NULL DEFAULT 'viewer',
    role_id UUID REFERENCES roles(id) ON DELETE SET NULL,
    is_active BOOLEAN NOT NULL DEFAULT true,
    status VARCHAR(20) NOT NULL DEFAULT 'accepted',
    invited_by_user_id UUID,
    invitation_token VARCHAR(64),
    invited_email VARCHAR(255),
    invited_at TIMESTAMPTZ,
    invitation_expires_at TIMESTAMPTZ,
    responded_at TIMESTAMPTZ,
    joined_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_organization_members_user_org UNIQUE (user_id, organization_id)
);
CREATE INDEX IF NOT EXISTS idx_organization_members_user ON organization_members (user_id);
CREATE INDEX IF NOT EXISTS idx_organization_members_organization ON organization_members (organization_id);

-- 8. Permissions
CREATE TABLE IF NOT EXISTS permissions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    resource VARCHAR(100) NOT NULL,
    action VARCHAR(50) NOT NULL,
    name VARCHAR(255) NOT NULL,
    description TEXT,
    category VARCHAR(100),
    is_active BOOLEAN NOT NULL DEFAULT true,
    applies_to_account_types JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_permissions_resource_action UNIQUE (resource, action)
);
CREATE INDEX IF NOT EXISTS idx_permissions_resource ON permissions (resource);

-- 9. Role Permissions
CREATE TABLE IF NOT EXISTS role_permissions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    role users_role_enum NOT NULL,
    role_id UUID REFERENCES roles(id) ON DELETE CASCADE,
    permission_id UUID NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
    organization_id UUID REFERENCES organizations(id) ON DELETE CASCADE,
    is_granted BOOLEAN NOT NULL DEFAULT true,
    conditions JSONB DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_role_permissions_role ON role_permissions (role);
CREATE INDEX IF NOT EXISTS idx_role_permissions_org ON role_permissions (organization_id);
CREATE INDEX IF NOT EXISTS idx_role_permissions_role_id_granted ON role_permissions (role_id, is_granted);

-- 10. User Permission Overrides
CREATE TABLE IF NOT EXISTS user_permissions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    permission_id UUID NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
    is_granted BOOLEAN NOT NULL,
    granted_by_user_id UUID,
    reason TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_user_permissions_user_org_perm UNIQUE (user_id, organization_id, permission_id)
);
CREATE INDEX IF NOT EXISTS idx_user_permissions_lookup ON user_permissions (user_id, organization_id);

-- 11. Sidebar Items
CREATE TABLE IF NOT EXISTS sidebar_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    label VARCHAR(255) NOT NULL,
    path VARCHAR(255),
    icon_name VARCHAR(100),
    parent_id UUID,
    sort_order INTEGER NOT NULL DEFAULT 0,
    is_visible BOOLEAN NOT NULL DEFAULT true,
    is_divider BOOLEAN NOT NULL DEFAULT false,
    section_label VARCHAR(100),
    allowed_account_types JSONB NOT NULL DEFAULT '[]'::jsonb,
    allowed_roles JSONB NOT NULL DEFAULT '[]'::jsonb,
    required_permission VARCHAR(255),
    description TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_sidebar_parent ON sidebar_items (parent_id);
CREATE INDEX IF NOT EXISTS idx_sidebar_sort ON sidebar_items (sort_order);

-- 12. In-App Notifications (queried by /auth/me for live badge timestamps)
CREATE TABLE IF NOT EXISTS in_app_notifications (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type VARCHAR(64) NOT NULL DEFAULT 'info',
    title VARCHAR(255) NOT NULL,
    body TEXT,
    link VARCHAR(500),
    read_at TIMESTAMPTZ,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_in_app_notifications_user_org ON in_app_notifications (user_id, organization_id, created_at DESC);
