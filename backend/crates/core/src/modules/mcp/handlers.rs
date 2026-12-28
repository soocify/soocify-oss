use axum::{
    extract::State,
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde_json::{json, Value};

use crate::state::AppState;

use super::{dto::rpc_error, service};

/// `GET /mcp` — Returns raw server metadata & capabilities (or 405 for SSE streams).
pub async fn describe(headers: HeaderMap) -> (StatusCode, Json<Value>) {
    let accepts = headers
        .get(header::ACCEPT)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");

    if accepts.contains("text/event-stream") {
        return (
            StatusCode::METHOD_NOT_ALLOWED,
            Json(json!({
                "error": "This server does not stream. Send JSON-RPC requests to this URL with POST."
            })),
        );
    }

    (StatusCode::OK, Json(service::describe_metadata()))
}

/// `POST /mcp` — JSON-RPC 2.0 Streamable HTTP endpoint (returns raw JSON-RPC, not ApiResponse).
pub async fn handle_rpc(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    let token = extract_bearer_token(&headers);
    let caller = match service::authenticate_token(&state.db, &state.config, token.as_deref()).await
    {
        Ok(c) => c,
        Err(msg) => {
            let mut resp = (
                StatusCode::UNAUTHORIZED,
                Json(rpc_error(Value::Null, -32001, msg)),
            )
                .into_response();
            let origin = state.config.api_url.trim().trim_end_matches('/');
            if !origin.is_empty() {
                let challenge = format!(
                    "Bearer resource_metadata=\"{origin}/.well-known/oauth-protected-resource\""
                );
                if let Ok(val) = HeaderValue::from_str(&challenge) {
                    resp.headers_mut().insert(header::WWW_AUTHENTICATE, val);
                }
            }
            return resp;
        }
    };

    let outcome = service::handle_rpc_payload(&state.db, &state.config, &caller, body).await;
    for resources in outcome.changed_events {
        state.emit_org_changed(caller.organization_id, resources);
    }

    (StatusCode::OK, Json(outcome.body)).into_response()
}

fn extract_bearer_token(headers: &HeaderMap) -> Option<String> {
    if let Some(raw) = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
    {
        if let Some(token) = raw
            .strip_prefix("Bearer ")
            .or_else(|| raw.strip_prefix("bearer "))
        {
            let trimmed = token.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }

    if let Some(cookie_hdr) = headers.get(header::COOKIE).and_then(|v| v.to_str().ok()) {
        for part in cookie_hdr.split(';') {
            if let Some(val) = part.trim().strip_prefix("access_token=") {
                if !val.is_empty() {
                    return Some(val.to_string());
                }
            }
        }
    }

    None
}
