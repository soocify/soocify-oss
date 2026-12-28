use axum::{
    body::Bytes,
    extract::{Query, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Redirect, Response},
    Json,
};

use crate::{auth::AuthUser, error::AppResult, response::ApiResponse, state::AppState};

use super::{
    dto::{
        ApproveAuthorizeDto, ApproveAuthorizeResponse, AuthorizationServerMetadata,
        AuthorizeInfoQuery, AuthorizeInfoView, OAuthErrorResponse, ProtectedResourceMetadata,
        RegisterClientDto, TokenRequestDto,
    },
    model::OAuthError,
    service,
};

/// `GET /.well-known/oauth-protected-resource` (raw JSON per RFC 9728 — no ApiResponse envelope).
pub async fn protected_resource(State(state): State<AppState>) -> Json<ProtectedResourceMetadata> {
    Json(service::protected_resource_metadata(&state.config))
}

/// `GET /.well-known/oauth-authorization-server` & `/openid-configuration` (raw JSON per RFC 8414).
pub async fn authorization_server(
    State(state): State<AppState>,
) -> Json<AuthorizationServerMetadata> {
    Json(service::authorization_server_metadata(&state.config))
}

/// `GET /favicon.ico` — Redirects connector UIs to the frontend icon.
pub async fn favicon(State(state): State<AppState>) -> Response {
    let target = format!(
        "{}/favicon.ico",
        state.config.frontend_url.trim_end_matches('/')
    );
    let mut resp = Redirect::permanent(&target).into_response();
    resp.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("public, max-age=86400"),
    );
    resp
}

/// `POST /oauth/register` — RFC 7591 Dynamic Client Registration (raw JSON, no envelope).
pub async fn register(
    State(state): State<AppState>,
    Json(body): Json<RegisterClientDto>,
) -> Response {
    match service::register_client(&state.db, &state.config, body).await {
        Ok(res) => (StatusCode::CREATED, Json(res)).into_response(),
        Err(err) => oauth_error_response(err),
    }
}

/// `POST /oauth/token` — RFC 6749 §4.1.3 + PKCE S256 token endpoint (accepts JSON or form-urlencoded).
pub async fn token(State(state): State<AppState>, headers: HeaderMap, body: Bytes) -> Response {
    let dto = match parse_token_request(&headers, &body) {
        Ok(d) => d,
        Err(err) => return with_no_store(oauth_error_response(err)),
    };

    let resp = match service::exchange_token(&state.db, &state.config, dto).await {
        Ok((res, org_id)) => {
            state.emit_org_changed(org_id, &["developer"]);
            (StatusCode::OK, Json(res)).into_response()
        }
        Err(err) => oauth_error_response(err),
    };
    with_no_store(resp)
}

/// `GET /oauth/authorize-info` — Consent screen details for authenticated admins.
pub async fn describe_authorize(
    auth: AuthUser,
    State(state): State<AppState>,
    Query(query): Query<AuthorizeInfoQuery>,
) -> AppResult<ApiResponse<AuthorizeInfoView>> {
    require_developer_manage(&auth, &state.db).await?;
    let info = service::describe_request(
        &state.db,
        &state.config,
        auth.organization_id,
        &query.client_id,
        &query.redirect_uri,
    )
    .await?;
    Ok(ApiResponse::ok(info))
}

/// `POST /oauth/authorize` — Approve consent and issue a 5-minute PKCE-bound code.
pub async fn approve_authorize(
    auth: AuthUser,
    State(state): State<AppState>,
    Json(body): Json<ApproveAuthorizeDto>,
) -> AppResult<ApiResponse<ApproveAuthorizeResponse>> {
    require_developer_manage(&auth, &state.db).await?;
    let res = service::approve_request(
        &state.db,
        &state.config,
        auth.organization_id,
        auth.id,
        body,
    )
    .await?;
    Ok(ApiResponse::ok(res))
}

async fn require_developer_manage(auth: &AuthUser, db: &sqlx::PgPool) -> AppResult<()> {
    if auth
        .require_permission(db, "developer", "manage")
        .await
        .is_ok()
    {
        return Ok(());
    }
    auth.require_permission(db, "settings", "update").await
}

fn oauth_error_response(err: OAuthError) -> Response {
    let status = if err.code == "server_error" {
        StatusCode::INTERNAL_SERVER_ERROR
    } else {
        StatusCode::BAD_REQUEST
    };
    (
        status,
        Json(OAuthErrorResponse {
            error: err.code.to_string(),
            error_description: err.description,
        }),
    )
        .into_response()
}

fn with_no_store(mut resp: Response) -> Response {
    resp.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    resp
}

fn parse_token_request(headers: &HeaderMap, body: &Bytes) -> Result<TokenRequestDto, OAuthError> {
    let content_type = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();

    if content_type.contains("application/x-www-form-urlencoded") {
        let raw = std::str::from_utf8(body)
            .map_err(|_| OAuthError::new("invalid_request", "Body must be valid UTF-8."))?;
        let mut dto = TokenRequestDto::default();
        for pair in raw.split('&') {
            if pair.is_empty() {
                continue;
            }
            let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
            let key = percent_decode(k);
            let val = percent_decode(v);
            match key.as_str() {
                "grant_type" => dto.grant_type = Some(val),
                "code" => dto.code = Some(val),
                "client_id" => dto.client_id = Some(val),
                "redirect_uri" => dto.redirect_uri = Some(val),
                "code_verifier" => dto.code_verifier = Some(val),
                _ => {}
            }
        }
        return Ok(dto);
    }

    serde_json::from_slice(body)
        .map_err(|_| OAuthError::new("invalid_request", "Malformed JSON token request."))
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b'%' if i + 2 < bytes.len() => {
                if let (Some(h), Some(l)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                    out.push((h << 4) | l);
                    i += 3;
                } else {
                    out.push(bytes[i]);
                    i += 1;
                }
            }
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}
