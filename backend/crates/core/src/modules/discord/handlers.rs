use axum::{
    extract::{Path, Query, State},
    http::StatusCode,
    response::{Html, IntoResponse, Response},
    Json,
};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::{auth::AuthUser, error::AppResult, response::ApiResponse, state::AppState};

use super::{
    dto::{
        ChannelAccessDto, ChannelInputDto, CreateAutoModDto, CreateDiscordEventDto,
        CreateInviteDto, DiscordCallbackQuery, DiscordInstallUrlQuery, DiscordInstallUrlView,
        DiscordServerView, DiscordStatusView, EditDiscordMessageDto, ModerationRequestDto,
        PostRulesDto, RecentMessagesQuery, RoleInputDto, SearchMembersQuery, SendDiscordMessageDto,
        SetDefaultChannelDto, UpdateServerDto,
    },
    service,
};

fn escape_html(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            c => out.push(c),
        }
    }
    out
}

fn result_page(ok: bool, title: &str, detail: &str, account: Option<Value>) -> String {
    let msg = if ok {
        json!({
            "type": "oauth-success",
            "platform": "discord",
            "account": account,
        })
    } else {
        json!({
            "type": "oauth-error",
            "platform": "discord",
            "error": title,
            "errorDescription": detail,
        })
    };
    let json_script = msg.to_string().replace('<', "\\u003c");
    let delay = if ok { 900 } else { 4000 };
    let icon = if ok { "&#9989;" } else { "&#9888;&#65039;" };
    format!(
        "<!DOCTYPE html><html><head><title>{t}</title><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\
        <style>body{{font-family:-apple-system,Segoe UI,Roboto,sans-serif;background:#0f1012;color:#f4f4f5;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0}}\
        .c{{background:#1a1b1f;border:1px solid #2a2b31;border-radius:16px;padding:32px;max-width:420px;text-align:center}}h2{{margin:12px 0}}p{{color:#a1a1aa;line-height:1.5}}</style></head>\
        <body><div class=\"c\"><div style=\"font-size:48px\">{icon}</div><h2>{t}</h2><p>{d}</p></div>\
        <script>try{{if(window.opener){{window.opener.postMessage({json_script},'*');setTimeout(function(){{window.close()}},{delay});}}}}catch(e){{}}</script></body></html>",
        t = escape_html(title),
        d = escape_html(detail),
    )
}

pub async fn status(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<DiscordStatusView>> {
    auth.require_permission(&state.db, "social_accounts", "read")
        .await?;
    Ok(ApiResponse::ok(service::status(&state.config)))
}

pub async fn install_url(
    auth: AuthUser,
    State(state): State<AppState>,
    Query(query): Query<DiscordInstallUrlQuery>,
) -> AppResult<ApiResponse<DiscordInstallUrlView>> {
    auth.require_permission(&state.db, "social_accounts", "write")
        .await?;
    let manage = matches!(query.manage.as_deref(), Some("true") | Some("1"));
    let url = service::install_url(
        &state.config,
        auth.organization_id,
        auth.id,
        query.client_id,
        manage,
    )?;
    Ok(ApiResponse::ok(DiscordInstallUrlView { url }))
}

/// Public OAuth popup callback for Discord bot install.
pub async fn callback(
    State(state): State<AppState>,
    Query(query): Query<DiscordCallbackQuery>,
) -> Response {
    if query.error.is_some() {
        let detail = query
            .error_description
            .as_deref()
            .unwrap_or("The install was cancelled.");
        return (
            StatusCode::BAD_REQUEST,
            Html(result_page(
                false,
                "Discord was not connected",
                detail,
                None,
            )),
        )
            .into_response();
    }

    let code = query.code.as_deref().unwrap_or("");
    let state_param = query.state.as_deref().unwrap_or("");

    match service::complete_install(
        &state.db,
        &state.config,
        code,
        state_param,
        query.permissions.as_deref(),
    )
    .await
    {
        Ok((account, org_id)) => {
            state.emit_org_changed(org_id, &["social_accounts"]);
            let title = format!("{} connected", account.account_name);
            let html = result_page(
                true,
                &title,
                "You can close this window.",
                Some(json!({
                    "id": account.id,
                    "platform": account.platform,
                    "accountName": account.account_name,
                })),
            );
            (StatusCode::OK, Html(html)).into_response()
        }
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Html(result_page(
                false,
                "Discord was not connected",
                &err.to_string(),
                None,
            )),
        )
            .into_response(),
    }
}

pub async fn servers(
    auth: AuthUser,
    State(state): State<AppState>,
) -> AppResult<ApiResponse<Vec<DiscordServerView>>> {
    auth.require_permission(&state.db, "social_accounts", "read")
        .await?;
    let list = service::list_servers(&state.db, auth.organization_id).await?;
    Ok(ApiResponse::ok(list))
}

pub async fn channels(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "posts", "read").await?;
    let data = service::list_channels(&state.db, auth.organization_id, id).await?;
    Ok(ApiResponse::ok(data))
}

pub async fn set_channel(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Json(body): Json<SetDefaultChannelDto>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "social_accounts", "write")
        .await?;
    let data =
        service::set_default_channel(&state.db, auth.organization_id, id, &body.channel_id).await?;
    state.emit_org_changed(auth.organization_id, &["social_accounts"]);
    Ok(ApiResponse::ok(data))
}

pub async fn stats(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "analytics", "read")
        .await?;
    let data = service::server_stats(&state.db, auth.organization_id, id).await?;
    Ok(ApiResponse::ok(data))
}

pub async fn send_message(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Json(body): Json<SendDiscordMessageDto>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "posts", "write").await?;
    let data = service::send_message(&state.db, auth.organization_id, id, body).await?;
    Ok(ApiResponse::created(data))
}

pub async fn recent_messages(
    auth: AuthUser,
    State(state): State<AppState>,
    Path((id, channel_id)): Path<(Uuid, String)>,
    Query(query): Query<RecentMessagesQuery>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "posts", "read").await?;
    let limit = query.limit.unwrap_or(25);
    let data =
        service::recent_messages(&state.db, auth.organization_id, id, &channel_id, limit).await?;
    Ok(ApiResponse::ok(data))
}

pub async fn edit_message(
    auth: AuthUser,
    State(state): State<AppState>,
    Path((id, channel_id, message_id)): Path<(Uuid, String, String)>,
    Json(body): Json<EditDiscordMessageDto>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "posts", "write").await?;
    let data = service::edit_message(
        &state.db,
        auth.organization_id,
        id,
        &channel_id,
        &message_id,
        &body.content,
    )
    .await?;
    Ok(ApiResponse::ok(data))
}

pub async fn delete_message(
    auth: AuthUser,
    State(state): State<AppState>,
    Path((id, channel_id, message_id)): Path<(Uuid, String, String)>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "posts", "write").await?;
    let data = service::delete_message(
        &state.db,
        auth.organization_id,
        id,
        &channel_id,
        &message_id,
    )
    .await?;
    Ok(ApiResponse::ok(data))
}

pub async fn pin_message(
    auth: AuthUser,
    State(state): State<AppState>,
    Path((id, channel_id, message_id)): Path<(Uuid, String, String)>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "posts", "write").await?;
    let data = service::set_pin(
        &state.db,
        auth.organization_id,
        id,
        &channel_id,
        &message_id,
        true,
    )
    .await?;
    Ok(ApiResponse::ok(data))
}

pub async fn unpin_message(
    auth: AuthUser,
    State(state): State<AppState>,
    Path((id, channel_id, message_id)): Path<(Uuid, String, String)>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "posts", "write").await?;
    let data = service::set_pin(
        &state.db,
        auth.organization_id,
        id,
        &channel_id,
        &message_id,
        false,
    )
    .await?;
    Ok(ApiResponse::ok(data))
}

pub async fn events(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "posts", "read").await?;
    let data = service::list_events(&state.db, auth.organization_id, id).await?;
    Ok(ApiResponse::ok(data))
}

pub async fn create_event(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Json(body): Json<CreateDiscordEventDto>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "posts", "write").await?;
    let data = service::create_event(&state.db, auth.organization_id, id, body).await?;
    Ok(ApiResponse::created(data))
}

pub async fn delete_event(
    auth: AuthUser,
    State(state): State<AppState>,
    Path((id, event_id)): Path<(Uuid, String)>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "posts", "write").await?;
    let data = service::delete_event(&state.db, auth.organization_id, id, &event_id).await?;
    Ok(ApiResponse::ok(data))
}

pub async fn roles(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "social_accounts", "read")
        .await?;
    let data = service::list_roles(&state.db, auth.organization_id, id).await?;
    Ok(ApiResponse::ok(data))
}

pub async fn members(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Query(query): Query<SearchMembersQuery>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "social_accounts", "write")
        .await?;
    let q = query.q.as_deref().unwrap_or("");
    let data = service::find_members(&state.db, auth.organization_id, id, q).await?;
    Ok(ApiResponse::ok(data))
}

pub async fn moderate(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Json(body): Json<ModerationRequestDto>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "social_accounts", "write")
        .await?;
    let data = service::moderate(&state.db, auth.organization_id, id, body).await?;
    Ok(ApiResponse::ok(data))
}

pub async fn structure(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "social_accounts", "read")
        .await?;
    let data = service::structure(&state.db, auth.organization_id, id).await?;
    Ok(ApiResponse::ok(data))
}

pub async fn create_channel(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Json(body): Json<ChannelInputDto>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "social_accounts", "write")
        .await?;
    let data = service::create_channel(&state.db, auth.organization_id, id, body).await?;
    Ok(ApiResponse::created(data))
}

pub async fn update_channel(
    auth: AuthUser,
    State(state): State<AppState>,
    Path((id, channel_id)): Path<(Uuid, String)>,
    Json(body): Json<ChannelInputDto>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "social_accounts", "write")
        .await?;
    let data =
        service::update_channel(&state.db, auth.organization_id, id, &channel_id, body).await?;
    Ok(ApiResponse::ok(data))
}

pub async fn delete_channel(
    auth: AuthUser,
    State(state): State<AppState>,
    Path((id, channel_id)): Path<(Uuid, String)>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "social_accounts", "write")
        .await?;
    let data = service::delete_channel(&state.db, auth.organization_id, id, &channel_id).await?;
    Ok(ApiResponse::ok(data))
}

pub async fn channel_access(
    auth: AuthUser,
    State(state): State<AppState>,
    Path((id, channel_id)): Path<(Uuid, String)>,
    Json(body): Json<ChannelAccessDto>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "social_accounts", "write")
        .await?;
    let data =
        service::set_channel_access(&state.db, auth.organization_id, id, &channel_id, body).await?;
    Ok(ApiResponse::ok(data))
}

pub async fn create_role(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Json(body): Json<RoleInputDto>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "social_accounts", "write")
        .await?;
    let data = service::create_role(&state.db, auth.organization_id, id, body).await?;
    Ok(ApiResponse::created(data))
}

pub async fn update_role(
    auth: AuthUser,
    State(state): State<AppState>,
    Path((id, role_id)): Path<(Uuid, String)>,
    Json(body): Json<RoleInputDto>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "social_accounts", "write")
        .await?;
    let data = service::update_role(&state.db, auth.organization_id, id, &role_id, body).await?;
    Ok(ApiResponse::ok(data))
}

pub async fn delete_role(
    auth: AuthUser,
    State(state): State<AppState>,
    Path((id, role_id)): Path<(Uuid, String)>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "social_accounts", "write")
        .await?;
    let data = service::delete_role(&state.db, auth.organization_id, id, &role_id).await?;
    Ok(ApiResponse::ok(data))
}

pub async fn post_rules(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Json(body): Json<PostRulesDto>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "social_accounts", "write")
        .await?;
    let data = service::post_rules(&state.db, auth.organization_id, id, body).await?;
    Ok(ApiResponse::ok(data))
}

pub async fn automod_rules(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "social_accounts", "read")
        .await?;
    let data = service::list_automod_rules(&state.db, auth.organization_id, id).await?;
    Ok(ApiResponse::ok(data))
}

pub async fn create_automod_rule(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Json(body): Json<CreateAutoModDto>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "social_accounts", "write")
        .await?;
    let data = service::create_automod_rule(&state.db, auth.organization_id, id, body).await?;
    Ok(ApiResponse::created(data))
}

pub async fn delete_automod_rule(
    auth: AuthUser,
    State(state): State<AppState>,
    Path((id, rule_id)): Path<(Uuid, String)>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "social_accounts", "write")
        .await?;
    let data = service::delete_automod_rule(&state.db, auth.organization_id, id, &rule_id).await?;
    Ok(ApiResponse::ok(data))
}

pub async fn update_server(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Json(body): Json<UpdateServerDto>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "social_accounts", "write")
        .await?;
    let data = service::update_server(&state.db, auth.organization_id, id, body).await?;
    state.emit_org_changed(auth.organization_id, &["social_accounts"]);
    Ok(ApiResponse::ok(data))
}

pub async fn create_invite(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Json(body): Json<CreateInviteDto>,
) -> AppResult<ApiResponse<Value>> {
    auth.require_permission(&state.db, "posts", "write").await?;
    let data = service::create_invite(&state.db, auth.organization_id, id, body).await?;
    Ok(ApiResponse::created(data))
}
