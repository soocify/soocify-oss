-- Soocify OSS Rust Backend — Wave 6 Schema
-- AI Chat (Conversations, Messages, Pending Actions), MCP OAuth 2.1 (Clients, Codes, Tokens),
-- Discord Connections & Settings, Webhook Data Deletions, and column additions for existing tables.
-- Idempotent so it runs cleanly on both fresh installs and existing Soocify databases.

-- 1. Column additions on existing tables
ALTER TABLE ai_content_profiles
    ADD COLUMN IF NOT EXISTS auto_approve_tools TEXT[] NOT NULL DEFAULT '{}';

ALTER TABLE api_keys
    ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true;

-- 2. AI Chat Conversations
CREATE TABLE IF NOT EXISTS ai_conversations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    title VARCHAR(200),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_ai_conversations_org_user
    ON ai_conversations (organization_id, user_id);
CREATE INDEX IF NOT EXISTS idx_ai_conversations_org_updated
    ON ai_conversations (organization_id, updated_at DESC);

-- 3. AI Chat Messages
CREATE TABLE IF NOT EXISTS ai_messages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    conversation_id UUID NOT NULL REFERENCES ai_conversations(id) ON DELETE CASCADE,
    role VARCHAR(16) NOT NULL,
    content TEXT,
    tool_calls JSONB,
    tool_call_id VARCHAR(80),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_ai_messages_conversation
    ON ai_messages (conversation_id, created_at ASC);

-- 4. AI Chat Pending Actions (human-in-the-loop proposals)
CREATE TABLE IF NOT EXISTS ai_pending_actions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    conversation_id UUID NOT NULL REFERENCES ai_conversations(id) ON DELETE CASCADE,
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    tool VARCHAR(60) NOT NULL,
    tool_call_id VARCHAR(80),
    args JSONB NOT NULL DEFAULT '{}'::jsonb,
    summary TEXT NOT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'pending',
    result JSONB,
    error_message TEXT,
    decided_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_ai_pending_actions_conversation
    ON ai_pending_actions (conversation_id);
CREATE INDEX IF NOT EXISTS idx_ai_pending_actions_org_status
    ON ai_pending_actions (organization_id, status);

-- 5. MCP OAuth 2.1 Dynamic Clients (RFC 7591)
CREATE TABLE IF NOT EXISTS mcp_oauth_clients (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id TEXT NOT NULL UNIQUE,
    client_name VARCHAR(120) NOT NULL,
    redirect_uris TEXT[] NOT NULL DEFAULT '{}',
    grant_types TEXT[] NOT NULL DEFAULT ARRAY['authorization_code']::text[],
    response_types TEXT[] NOT NULL DEFAULT ARRAY['code']::text[],
    token_endpoint_auth_method VARCHAR(32) NOT NULL DEFAULT 'none',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mcp_oauth_clients_client_id
    ON mcp_oauth_clients (client_id);

-- 6. MCP OAuth 2.1 Authorization Codes (PKCE S256, single-use)
CREATE TABLE IF NOT EXISTS mcp_oauth_codes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code_hash VARCHAR(128) NOT NULL UNIQUE,
    nonce VARCHAR(64) NOT NULL UNIQUE,
    client_id TEXT NOT NULL,
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    redirect_uri TEXT NOT NULL,
    code_challenge VARCHAR(255) NOT NULL,
    code_challenge_method VARCHAR(16) NOT NULL DEFAULT 'S256',
    scopes TEXT[] NOT NULL DEFAULT ARRAY['*']::text[],
    expires_at TIMESTAMPTZ NOT NULL,
    used_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mcp_oauth_codes_hash
    ON mcp_oauth_codes (code_hash);
CREATE INDEX IF NOT EXISTS idx_mcp_oauth_codes_expires
    ON mcp_oauth_codes (expires_at);

-- 7. MCP OAuth 2.1 Issued Tokens (audit trail linked to api_keys)
CREATE TABLE IF NOT EXISTS mcp_oauth_tokens (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    client_id TEXT NOT NULL,
    client_name VARCHAR(120) NOT NULL,
    api_key_id UUID REFERENCES api_keys(id) ON DELETE SET NULL,
    token_hash VARCHAR(128) NOT NULL UNIQUE,
    scopes TEXT[] NOT NULL DEFAULT ARRAY['*']::text[],
    expires_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mcp_oauth_tokens_org
    ON mcp_oauth_tokens (organization_id);
CREATE INDEX IF NOT EXISTS idx_mcp_oauth_tokens_hash
    ON mcp_oauth_tokens (token_hash);

-- 8. Discord Connections & Guild Settings
CREATE TABLE IF NOT EXISTS discord_connections (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    social_account_id UUID REFERENCES social_accounts(id) ON DELETE CASCADE,
    guild_id VARCHAR(64) NOT NULL,
    guild_name VARCHAR(255) NOT NULL,
    icon_url TEXT,
    default_channel_id VARCHAR(64),
    default_channel_name VARCHAR(255),
    manage_enabled BOOLEAN NOT NULL DEFAULT false,
    permissions VARCHAR(64),
    settings JSONB NOT NULL DEFAULT '{}'::jsonb,
    connected_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    is_active BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_discord_connections_org_guild UNIQUE (organization_id, guild_id)
);
CREATE INDEX IF NOT EXISTS idx_discord_connections_org
    ON discord_connections (organization_id);
CREATE INDEX IF NOT EXISTS idx_discord_connections_social_account
    ON discord_connections (social_account_id);

-- 9. Webhook Data Deletion Requests (Meta / Threads compliance callbacks)
CREATE TABLE IF NOT EXISTS webhook_data_deletions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    confirmation_code VARCHAR(64) NOT NULL UNIQUE,
    platform VARCHAR(32) NOT NULL,
    external_user_id VARCHAR(255) NOT NULL,
    status VARCHAR(32) NOT NULL DEFAULT 'completed',
    accounts_affected INTEGER NOT NULL DEFAULT 0,
    requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    completed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_webhook_data_deletions_code
    ON webhook_data_deletions (confirmation_code);
