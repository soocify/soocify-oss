use axum::{
    extract::{Query, State},
    routing::get,
    Json, Router,
};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

use crate::{auth::AuthUser, error::AppResult, response::ApiResponse, state::AppState};

#[derive(Debug, Serialize, sqlx::FromRow, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct BrandingView {
    pub id: Uuid,
    pub organization_id: Uuid,
    pub product_name: Option<String>,
    pub logo_url: Option<String>,
    pub primary_color: Option<String>,
    pub accent_color: Option<String>,
    pub email_from_name: Option<String>,
    pub email_from_address: Option<String>,
    pub email_domain_verified: bool,
    pub email_footer: Option<String>,
    pub custom_domain: Option<String>,
    pub custom_domain_verified: bool,
    pub hide_platform_branding: bool,
    pub video_logo_url: Option<String>,
    pub video_logo_position: String,
    pub video_logo_opacity: i32,
    pub video_font: Option<String>,
    pub video_text_color: Option<String>,
    pub video_caption_background: Option<String>,
    pub video_cta: Option<String>,
    pub video_outro_enabled: bool,
}

#[derive(Debug, Deserialize)]
pub struct PublicBrandingQuery {
    pub host: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateBrandingDto {
    pub product_name: Option<String>,
    pub logo_url: Option<String>,
    pub primary_color: Option<String>,
    pub accent_color: Option<String>,
    pub email_from_name: Option<String>,
    pub email_from_address: Option<String>,
    pub email_footer: Option<String>,
    pub custom_domain: Option<String>,
    pub hide_platform_branding: Option<bool>,
    pub video_logo_url: Option<String>,
    pub video_logo_position: Option<String>,
    pub video_logo_opacity: Option<i32>,
    pub video_font: Option<String>,
    pub video_text_color: Option<String>,
    pub video_caption_background: Option<String>,
    pub video_cta: Option<String>,
    pub video_outro_enabled: Option<bool>,
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/branding/public", get(get_public))
        .route("/branding", get(get_current).patch(update_current))
}

pub async fn get_public(
    State(state): State<AppState>,
    Query(query): Query<PublicBrandingQuery>,
) -> AppResult<ApiResponse<Option<BrandingView>>> {
    let host = query.host.unwrap_or_default().trim().to_ascii_lowercase();
    if host.is_empty() {
        return Ok(ApiResponse::ok(None));
    }
    let row: Option<BrandingView> = sqlx::query_as(
        r#"
        SELECT id, organization_id, product_name, logo_url, primary_color, accent_color,
               email_from_name, email_from_address, email_domain_verified, email_footer,
               custom_domain, custom_domain_verified, hide_platform_branding,
               video_logo_url, video_logo_position, video_logo_opacity, video_font,
               video_text_color, video_caption_background, video_cta, video_outro_enabled
          FROM organization_branding
         WHERE LOWER(custom_domain) = $1
           AND custom_domain_verified = true
         LIMIT 1
        "#,
    )
    .bind(host)
    .fetch_optional(&state.db)
    .await?;

    Ok(ApiResponse::ok(row))
}

pub async fn get_current(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Option<BrandingView>>> {
    let row: Option<BrandingView> = sqlx::query_as(
        r#"
        SELECT id, organization_id, product_name, logo_url, primary_color, accent_color,
               email_from_name, email_from_address, email_domain_verified, email_footer,
               custom_domain, custom_domain_verified, hide_platform_branding,
               video_logo_url, video_logo_position, video_logo_opacity, video_font,
               video_text_color, video_caption_background, video_cta, video_outro_enabled
          FROM organization_branding
         WHERE organization_id = $1
         LIMIT 1
        "#,
    )
    .bind(auth.organization_id)
    .fetch_optional(&state.db)
    .await?;

    Ok(ApiResponse::ok(row))
}

pub async fn update_current(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<UpdateBrandingDto>,
) -> AppResult<ApiResponse<BrandingView>> {
    auth.require_roles(&["super_admin", "admin"])?;

    let row: BrandingView = sqlx::query_as(
        r#"
        INSERT INTO organization_branding (
            organization_id, product_name, logo_url, primary_color, accent_color,
            email_from_name, email_from_address, email_footer, custom_domain,
            hide_platform_branding, video_logo_url, video_logo_position, video_logo_opacity,
            video_font, video_text_color, video_caption_background, video_cta, video_outro_enabled
        )
        VALUES (
            $1, $2, $3, $4, $5, $6, $7, $8, $9,
            COALESCE($10, false), $11, COALESCE($12, 'none'), COALESCE($13, 85),
            $14, $15, $16, $17, COALESCE($18, false)
        )
        ON CONFLICT (organization_id) DO UPDATE SET
            product_name = COALESCE($2, organization_branding.product_name),
            logo_url = COALESCE($3, organization_branding.logo_url),
            primary_color = COALESCE($4, organization_branding.primary_color),
            accent_color = COALESCE($5, organization_branding.accent_color),
            email_from_name = COALESCE($6, organization_branding.email_from_name),
            email_from_address = COALESCE($7, organization_branding.email_from_address),
            email_footer = COALESCE($8, organization_branding.email_footer),
            custom_domain = COALESCE($9, organization_branding.custom_domain),
            hide_platform_branding = COALESCE($10, organization_branding.hide_platform_branding),
            video_logo_url = COALESCE($11, organization_branding.video_logo_url),
            video_logo_position = COALESCE($12, organization_branding.video_logo_position),
            video_logo_opacity = COALESCE($13, organization_branding.video_logo_opacity),
            video_font = COALESCE($14, organization_branding.video_font),
            video_text_color = COALESCE($15, organization_branding.video_text_color),
            video_caption_background = COALESCE($16, organization_branding.video_caption_background),
            video_cta = COALESCE($17, organization_branding.video_cta),
            video_outro_enabled = COALESCE($18, organization_branding.video_outro_enabled),
            updated_at = NOW()
        RETURNING id, organization_id, product_name, logo_url, primary_color, accent_color,
                  email_from_name, email_from_address, email_domain_verified, email_footer,
                  custom_domain, custom_domain_verified, hide_platform_branding,
                  video_logo_url, video_logo_position, video_logo_opacity, video_font,
                  video_text_color, video_caption_background, video_cta, video_outro_enabled
        "#,
    )
    .bind(auth.organization_id)
    .bind(body.product_name)
    .bind(body.logo_url)
    .bind(body.primary_color)
    .bind(body.accent_color)
    .bind(body.email_from_name)
    .bind(body.email_from_address)
    .bind(body.email_footer)
    .bind(body.custom_domain)
    .bind(body.hide_platform_branding)
    .bind(body.video_logo_url)
    .bind(body.video_logo_position)
    .bind(body.video_logo_opacity)
    .bind(body.video_font)
    .bind(body.video_text_color)
    .bind(body.video_caption_background)
    .bind(body.video_cta)
    .bind(body.video_outro_enabled)
    .fetch_one(&state.db)
    .await?;

    state.emit_org_changed(auth.organization_id, &["branding"]);
    Ok(ApiResponse::ok(row))
}
