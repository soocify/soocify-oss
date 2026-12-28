use serde_json::Value;
use sqlx::PgPool;
use uuid::Uuid;

use crate::error::AppResult;

use super::model::DiscordAccountRow;

pub async fn list_discord_accounts(
    db: &PgPool,
    organization_id: Uuid,
) -> AppResult<Vec<DiscordAccountRow>> {
    let rows = sqlx::query_as(
        r#"
        SELECT id, organization_id, client_id, account_id, account_name,
               profile_image_url, follower_count, is_active,
               COALESCE(metadata, '{}'::jsonb) AS metadata,
               created_at, updated_at
          FROM social_accounts
         WHERE organization_id = $1 AND platform = 'discord'::social_accounts_platform_enum
         ORDER BY created_at DESC
        "#,
    )
    .bind(organization_id)
    .fetch_all(db)
    .await?;
    Ok(rows)
}

pub async fn find_discord_account(
    db: &PgPool,
    organization_id: Uuid,
    account_id: Uuid,
) -> AppResult<Option<DiscordAccountRow>> {
    let row = sqlx::query_as(
        r#"
        SELECT id, organization_id, client_id, account_id, account_name,
               profile_image_url, follower_count, is_active,
               COALESCE(metadata, '{}'::jsonb) AS metadata,
               created_at, updated_at
          FROM social_accounts
         WHERE id = $1
           AND organization_id = $2
           AND platform = 'discord'::social_accounts_platform_enum
         LIMIT 1
        "#,
    )
    .bind(account_id)
    .bind(organization_id)
    .fetch_optional(db)
    .await?;
    Ok(row)
}

#[allow(clippy::too_many_arguments)]
pub async fn upsert_discord_account_and_connection(
    db: &PgPool,
    organization_id: Uuid,
    user_id: Uuid,
    client_id: Option<Uuid>,
    guild_id: &str,
    guild_name: &str,
    icon_url: Option<&str>,
    member_count: i32,
    default_channel_id: Option<&str>,
    default_channel_name: Option<&str>,
    manage_enabled: bool,
    permissions: Option<&str>,
    metadata: &Value,
) -> AppResult<DiscordAccountRow> {
    let mut tx = db.begin().await?;

    let account: DiscordAccountRow = sqlx::query_as(
        r#"
        INSERT INTO social_accounts (
            organization_id, client_id, platform, account_name, account_id,
            access_token, profile_image_url, follower_count, is_active, metadata
        )
        VALUES (
            $1, $2, 'discord'::social_accounts_platform_enum, $3, $4,
            'discord-bot', $5, $6, true, $7
        )
        ON CONFLICT (organization_id, platform, account_id) DO UPDATE SET
            account_name = EXCLUDED.account_name,
            profile_image_url = EXCLUDED.profile_image_url,
            follower_count = EXCLUDED.follower_count,
            is_active = true,
            needs_reconnect = false,
            reconnect_reason = NULL,
            metadata = EXCLUDED.metadata,
            updated_at = NOW()
        RETURNING id, organization_id, client_id, account_id, account_name,
                  profile_image_url, follower_count, is_active,
                  COALESCE(metadata, '{}'::jsonb) AS metadata,
                  created_at, updated_at
        "#,
    )
    .bind(organization_id)
    .bind(client_id)
    .bind(guild_name)
    .bind(guild_id)
    .bind(icon_url)
    .bind(member_count)
    .bind(metadata)
    .fetch_one(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO discord_connections (
            organization_id, social_account_id, guild_id, guild_name, icon_url,
            default_channel_id, default_channel_name, manage_enabled, permissions,
            connected_by_user_id, is_active
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, true)
        ON CONFLICT (organization_id, guild_id) DO UPDATE SET
            social_account_id = EXCLUDED.social_account_id,
            guild_name = EXCLUDED.guild_name,
            icon_url = EXCLUDED.icon_url,
            default_channel_id = EXCLUDED.default_channel_id,
            default_channel_name = EXCLUDED.default_channel_name,
            manage_enabled = EXCLUDED.manage_enabled,
            permissions = EXCLUDED.permissions,
            is_active = true,
            updated_at = NOW()
        "#,
    )
    .bind(organization_id)
    .bind(account.id)
    .bind(guild_id)
    .bind(guild_name)
    .bind(icon_url)
    .bind(default_channel_id)
    .bind(default_channel_name)
    .bind(manage_enabled)
    .bind(permissions)
    .bind(user_id)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(account)
}

pub async fn update_account_metadata_and_channel(
    db: &PgPool,
    account_id: Uuid,
    organization_id: Uuid,
    guild_id: &str,
    metadata: &Value,
    channel_id: Option<&str>,
    channel_name: Option<&str>,
) -> AppResult<()> {
    sqlx::query(
        "UPDATE social_accounts SET metadata = $2, updated_at = NOW() WHERE id = $1 AND organization_id = $3",
    )
    .bind(account_id)
    .bind(metadata)
    .bind(organization_id)
    .execute(db)
    .await?;

    sqlx::query(
        r#"
        UPDATE discord_connections
           SET default_channel_id = $3,
               default_channel_name = $4,
               updated_at = NOW()
         WHERE organization_id = $1 AND guild_id = $2
        "#,
    )
    .bind(organization_id)
    .bind(guild_id)
    .bind(channel_id)
    .bind(channel_name)
    .execute(db)
    .await?;

    Ok(())
}

pub async fn update_follower_count(
    db: &PgPool,
    account_id: Uuid,
    follower_count: i32,
) -> AppResult<()> {
    sqlx::query("UPDATE social_accounts SET follower_count = $2, updated_at = NOW() WHERE id = $1")
        .bind(account_id)
        .bind(follower_count)
        .execute(db)
        .await?;
    Ok(())
}

pub async fn update_guild_name(
    db: &PgPool,
    account_id: Uuid,
    organization_id: Uuid,
    guild_id: &str,
    guild_name: &str,
) -> AppResult<()> {
    sqlx::query("UPDATE social_accounts SET account_name = $2, updated_at = NOW() WHERE id = $1")
        .bind(account_id)
        .bind(guild_name)
        .execute(db)
        .await?;

    sqlx::query(
        "UPDATE discord_connections SET guild_name = $3, updated_at = NOW() WHERE organization_id = $1 AND guild_id = $2",
    )
    .bind(organization_id)
    .bind(guild_id)
    .bind(guild_name)
    .execute(db)
    .await?;

    Ok(())
}
