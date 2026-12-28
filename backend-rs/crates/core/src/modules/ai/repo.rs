use chrono::{DateTime, Utc};
use serde_json::Value;
use sqlx::PgPool;
use uuid::Uuid;

use super::{
    dto::{AiContentProfileView, AiGenerationView, AiTemplateView, UpdateAiProfileDto},
    model::{AiUsageModalityRow, AiUsageSummaryRow},
};

pub async fn find_profile(
    pool: &PgPool,
    organization_id: Uuid,
    client_id: Option<Uuid>,
    social_account_id: Option<Uuid>,
) -> Result<Option<AiContentProfileView>, sqlx::Error> {
    sqlx::query_as(
        r#"
        SELECT id, organization_id, client_id, social_account_id, industry, website_url,
               brand_voice, audience, default_cta, banned_words, languages, emoji_policy,
               extra_context, created_at, updated_at
          FROM ai_content_profiles
         WHERE organization_id = $1
           AND client_id IS NOT DISTINCT FROM $2
           AND social_account_id IS NOT DISTINCT FROM $3
         ORDER BY created_at ASC
         LIMIT 1
        "#,
    )
    .bind(organization_id)
    .bind(client_id)
    .bind(social_account_id)
    .fetch_optional(pool)
    .await
}

pub async fn create_default_profile(
    pool: &PgPool,
    organization_id: Uuid,
    client_id: Option<Uuid>,
    social_account_id: Option<Uuid>,
) -> Result<AiContentProfileView, sqlx::Error> {
    sqlx::query_as(
        r#"
        INSERT INTO ai_content_profiles (organization_id, client_id, social_account_id)
        VALUES ($1, $2, $3)
        RETURNING id, organization_id, client_id, social_account_id, industry, website_url,
                  brand_voice, audience, default_cta, banned_words, languages, emoji_policy,
                  extra_context, created_at, updated_at
        "#,
    )
    .bind(organization_id)
    .bind(client_id)
    .bind(social_account_id)
    .fetch_one(pool)
    .await
}

pub async fn upsert_profile(
    pool: &PgPool,
    organization_id: Uuid,
    client_id: Option<Uuid>,
    social_account_id: Option<Uuid>,
    body: UpdateAiProfileDto,
    emoji_policy: Option<&str>,
) -> Result<AiContentProfileView, sqlx::Error> {
    let mut tx = pool.begin().await?;

    let existing_id: Option<Uuid> = sqlx::query_scalar(
        r#"
        SELECT id
          FROM ai_content_profiles
         WHERE organization_id = $1
           AND client_id IS NOT DISTINCT FROM $2
           AND social_account_id IS NOT DISTINCT FROM $3
         ORDER BY created_at ASC
         LIMIT 1
        "#,
    )
    .bind(organization_id)
    .bind(client_id)
    .bind(social_account_id)
    .fetch_optional(&mut *tx)
    .await?;

    let row: AiContentProfileView = if let Some(profile_id) = existing_id {
        sqlx::query_as(
            r#"
            UPDATE ai_content_profiles
               SET industry = COALESCE($2, industry),
                   website_url = COALESCE($3, website_url),
                   brand_voice = COALESCE($4, brand_voice),
                   audience = COALESCE($5, audience),
                   default_cta = COALESCE($6, default_cta),
                   banned_words = COALESCE($7, banned_words),
                   languages = COALESCE($8, languages),
                   emoji_policy = COALESCE($9, emoji_policy),
                   extra_context = COALESCE($10, extra_context),
                   updated_at = NOW()
             WHERE id = $1
            RETURNING id, organization_id, client_id, social_account_id, industry, website_url,
                      brand_voice, audience, default_cta, banned_words, languages, emoji_policy,
                      extra_context, created_at, updated_at
            "#,
        )
        .bind(profile_id)
        .bind(body.industry)
        .bind(body.website_url)
        .bind(body.brand_voice)
        .bind(body.audience)
        .bind(body.default_cta)
        .bind(body.banned_words)
        .bind(body.languages)
        .bind(emoji_policy)
        .bind(body.extra_context)
        .fetch_one(&mut *tx)
        .await?
    } else {
        sqlx::query_as(
            r#"
            INSERT INTO ai_content_profiles (
                organization_id, client_id, social_account_id, industry, website_url,
                brand_voice, audience, default_cta, banned_words, languages, emoji_policy,
                extra_context
            )
            VALUES (
                $1, $2, $3, $4, $5, $6, $7, $8,
                COALESCE($9, '{}'::text[]),
                COALESCE($10, ARRAY['en']::text[]),
                COALESCE($11, 'sparing'),
                $12
            )
            RETURNING id, organization_id, client_id, social_account_id, industry, website_url,
                      brand_voice, audience, default_cta, banned_words, languages, emoji_policy,
                      extra_context, created_at, updated_at
            "#,
        )
        .bind(organization_id)
        .bind(client_id)
        .bind(social_account_id)
        .bind(body.industry)
        .bind(body.website_url)
        .bind(body.brand_voice)
        .bind(body.audience)
        .bind(body.default_cta)
        .bind(body.banned_words)
        .bind(body.languages)
        .bind(emoji_policy)
        .bind(body.extra_context)
        .fetch_one(&mut *tx)
        .await?
    };

    tx.commit().await?;
    Ok(row)
}

pub async fn list_templates(
    pool: &PgPool,
    organization_id: Uuid,
) -> Result<Vec<AiTemplateView>, sqlx::Error> {
    sqlx::query_as(
        r#"
        SELECT id, organization_id, name, description, modality, prompt_template, variables,
               created_by_id, created_at, updated_at
          FROM ai_templates
         WHERE organization_id = $1
         ORDER BY created_at DESC
        "#,
    )
    .bind(organization_id)
    .fetch_all(pool)
    .await
}

pub async fn find_template(
    pool: &PgPool,
    id: Uuid,
    organization_id: Uuid,
) -> Result<Option<AiTemplateView>, sqlx::Error> {
    sqlx::query_as(
        r#"
        SELECT id, organization_id, name, description, modality, prompt_template, variables,
               created_by_id, created_at, updated_at
          FROM ai_templates
         WHERE id = $1 AND organization_id = $2
         LIMIT 1
        "#,
    )
    .bind(id)
    .bind(organization_id)
    .fetch_optional(pool)
    .await
}

#[allow(clippy::too_many_arguments)]
pub async fn insert_template(
    pool: &PgPool,
    organization_id: Uuid,
    created_by_id: Uuid,
    name: &str,
    description: Option<String>,
    modality: &str,
    prompt_template: &str,
    variables: Option<Value>,
) -> Result<AiTemplateView, sqlx::Error> {
    sqlx::query_as(
        r#"
        INSERT INTO ai_templates (
            organization_id, name, description, modality, prompt_template, variables, created_by_id
        )
        VALUES ($1, $2, $3, $4, $5, COALESCE($6, '[]'::jsonb), $7)
        RETURNING id, organization_id, name, description, modality, prompt_template, variables,
                  created_by_id, created_at, updated_at
        "#,
    )
    .bind(organization_id)
    .bind(name)
    .bind(description)
    .bind(modality)
    .bind(prompt_template)
    .bind(variables)
    .bind(created_by_id)
    .fetch_one(pool)
    .await
}

#[allow(clippy::too_many_arguments)]
pub async fn update_template(
    pool: &PgPool,
    id: Uuid,
    organization_id: Uuid,
    name: Option<String>,
    description: Option<String>,
    modality: Option<&str>,
    prompt_template: Option<String>,
    variables: Option<Value>,
) -> Result<Option<AiTemplateView>, sqlx::Error> {
    sqlx::query_as(
        r#"
        UPDATE ai_templates
           SET name = COALESCE($3, name),
               description = COALESCE($4, description),
               modality = COALESCE($5, modality),
               prompt_template = COALESCE($6, prompt_template),
               variables = COALESCE($7, variables),
               updated_at = NOW()
         WHERE id = $1 AND organization_id = $2
        RETURNING id, organization_id, name, description, modality, prompt_template, variables,
                  created_by_id, created_at, updated_at
        "#,
    )
    .bind(id)
    .bind(organization_id)
    .bind(name)
    .bind(description)
    .bind(modality)
    .bind(prompt_template)
    .bind(variables)
    .fetch_optional(pool)
    .await
}

pub async fn delete_template(
    pool: &PgPool,
    id: Uuid,
    organization_id: Uuid,
) -> Result<u64, sqlx::Error> {
    let res = sqlx::query("DELETE FROM ai_templates WHERE id = $1 AND organization_id = $2")
        .bind(id)
        .bind(organization_id)
        .execute(pool)
        .await?;
    Ok(res.rows_affected())
}

#[allow(clippy::too_many_arguments)]
pub async fn insert_running_generation(
    pool: &PgPool,
    organization_id: Uuid,
    user_id: Uuid,
    modality: &str,
    prompt: &str,
    platform: Option<&str>,
    model: &str,
    params: &Value,
) -> Result<Uuid, sqlx::Error> {
    sqlx::query_scalar(
        r#"
        INSERT INTO ai_generations (
            organization_id, user_id, modality, status, prompt, platform, model, params
        )
        VALUES ($1, $2, $3, 'running', $4, $5, $6, $7)
        RETURNING id
        "#,
    )
    .bind(organization_id)
    .bind(user_id)
    .bind(modality)
    .bind(prompt)
    .bind(platform)
    .bind(model)
    .bind(params)
    .fetch_one(pool)
    .await
}

pub async fn mark_generation_succeeded(
    pool: &PgPool,
    id: Uuid,
    outputs: &Value,
    duration_ms: i32,
) -> Result<AiGenerationView, sqlx::Error> {
    sqlx::query_as(
        r#"
        UPDATE ai_generations
           SET status = 'succeeded',
               outputs = $2,
               credits_spent = 0,
               cost_usd = 0,
               duration_ms = $3,
               finished_at = NOW(),
               updated_at = NOW()
         WHERE id = $1
        RETURNING id, organization_id, user_id, modality, status, prompt, platform, model,
                  outputs, credits_spent, cost_usd, duration_ms, params, error_message,
                  finished_at, created_at, updated_at
        "#,
    )
    .bind(id)
    .bind(outputs)
    .bind(duration_ms)
    .fetch_one(pool)
    .await
}

pub async fn mark_generation_failed(
    pool: &PgPool,
    id: Uuid,
    error_message: &str,
    duration_ms: i32,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        r#"
        UPDATE ai_generations
           SET status = 'failed',
               error_message = $2,
               duration_ms = $3,
               finished_at = NOW(),
               updated_at = NOW()
         WHERE id = $1
        "#,
    )
    .bind(id)
    .bind(error_message)
    .bind(duration_ms)
    .execute(pool)
    .await?;
    Ok(())
}

pub async fn list_generations(
    pool: &PgPool,
    organization_id: Uuid,
    modality: Option<&str>,
    status: Option<&str>,
    limit: i64,
) -> Result<Vec<AiGenerationView>, sqlx::Error> {
    sqlx::query_as(
        r#"
        SELECT id, organization_id, user_id, modality, status, prompt, platform, model,
               outputs, credits_spent, cost_usd, duration_ms, params, error_message,
               finished_at, created_at, updated_at
          FROM ai_generations
         WHERE organization_id = $1
           AND ($2::text IS NULL OR modality = $2)
           AND ($3::text IS NULL OR status = $3)
         ORDER BY created_at DESC
         LIMIT $4
        "#,
    )
    .bind(organization_id)
    .bind(modality)
    .bind(status)
    .bind(limit)
    .fetch_all(pool)
    .await
}

pub async fn find_generation(
    pool: &PgPool,
    id: Uuid,
    organization_id: Uuid,
) -> Result<Option<AiGenerationView>, sqlx::Error> {
    sqlx::query_as(
        r#"
        SELECT id, organization_id, user_id, modality, status, prompt, platform, model,
               outputs, credits_spent, cost_usd, duration_ms, params, error_message,
               finished_at, created_at, updated_at
          FROM ai_generations
         WHERE id = $1 AND organization_id = $2
         LIMIT 1
        "#,
    )
    .bind(id)
    .bind(organization_id)
    .fetch_optional(pool)
    .await
}

pub async fn usage_summary(
    pool: &PgPool,
    organization_id: Uuid,
    days: i32,
) -> Result<AiUsageSummaryRow, sqlx::Error> {
    sqlx::query_as(
        r#"
        SELECT
            COUNT(*)::bigint AS total_generations,
            COUNT(*) FILTER (WHERE status = 'succeeded')::bigint AS succeeded_generations,
            COUNT(*) FILTER (WHERE status = 'failed')::bigint AS failed_generations,
            COALESCE(SUM(credits_spent), 0)::bigint AS credits_spent,
            COALESCE(SUM(cost_usd), 0)::double precision AS cost_usd
          FROM ai_generations
         WHERE organization_id = $1
           AND created_at >= NOW() - make_interval(days => $2)
        "#,
    )
    .bind(organization_id)
    .bind(days)
    .fetch_one(pool)
    .await
}

pub async fn usage_by_modality(
    pool: &PgPool,
    organization_id: Uuid,
    days: i32,
) -> Result<Vec<AiUsageModalityRow>, sqlx::Error> {
    sqlx::query_as(
        r#"
        SELECT
            modality,
            COUNT(*)::bigint AS count,
            COALESCE(SUM(credits_spent), 0)::bigint AS credits_spent,
            COALESCE(SUM(cost_usd), 0)::double precision AS cost_usd
          FROM ai_generations
         WHERE organization_id = $1
           AND created_at >= NOW() - make_interval(days => $2)
         GROUP BY modality
         ORDER BY count DESC
        "#,
    )
    .bind(organization_id)
    .bind(days)
    .fetch_all(pool)
    .await
}

pub async fn count_generations_since(
    pool: &PgPool,
    organization_id: Uuid,
    since: DateTime<Utc>,
) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar(
        r#"
        SELECT COUNT(*)::bigint
          FROM ai_generations
         WHERE organization_id = $1
           AND created_at >= $2
        "#,
    )
    .bind(organization_id)
    .bind(since)
    .fetch_one(pool)
    .await
}

pub async fn count_total_generations(
    pool: &PgPool,
    organization_id: Uuid,
) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar("SELECT COUNT(*)::bigint FROM ai_generations WHERE organization_id = $1")
        .bind(organization_id)
        .fetch_one(pool)
        .await
}
