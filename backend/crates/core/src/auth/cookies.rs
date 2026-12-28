//! Wire-compatible HttpOnly session cookie & double-submit CSRF helpers
//! matching NestJS `auth-cookies.ts`.
//!
//! Cookie layout:
//! - `sf_at`: HttpOnly access JWT (`Path=/`, `SameSite=Lax`)
//! - `sf_rt`: HttpOnly refresh JWT (`Path=/{api_prefix}/auth`, `SameSite=Lax`)
//! - `sf_csrf`: JS-readable CSRF token (`Path=/`, `SameSite=Lax`, no `HttpOnly`)

use std::{borrow::Cow, collections::HashMap};

use axum::{
    extract::State,
    http::{header, HeaderMap, HeaderName, HeaderValue},
    routing::get,
    Router,
};
use serde_json::Value;

use crate::{
    auth::random_hex,
    config::AppConfig,
    error::{AppError, AppResult},
    response::ApiResponse,
    state::AppState,
};

pub const ACCESS_COOKIE: &str = "sf_at";
pub const REFRESH_COOKIE: &str = "sf_rt";
pub const CSRF_COOKIE: &str = "sf_csrf";
pub const CSRF_HEADER: &str = "x-csrf-token";
pub const AUTH_MODE_HEADER: &str = "x-auth-mode";

const LEGACY_ACCESS_COOKIES: &[&str] = &["access_token", "token"];
const CSRF_TOKEN_BYTES: usize = 32;

/// Indicates where an incoming access token was extracted from.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AuthTokenSource {
    /// `Authorization: Bearer <token>` header.
    Bearer,
    /// Primary `sf_at` HttpOnly cookie.
    Cookie,
    /// Legacy `access_token` or `token` cookie.
    LegacyCookie,
}

impl AuthTokenSource {
    /// Returns `true` when authentication came from a browser cookie (and thus
    /// requires CSRF double-submit verification on state-changing requests).
    pub fn is_cookie(self) -> bool {
        matches!(self, Self::Cookie | Self::LegacyCookie)
    }
}

/// Parses an HTTP `Cookie` request header value into a `name -> value` map.
///
/// Follows RFC 6265 ordering: if a cookie name appears more than once, the
/// first occurrence (most specific path) wins.
pub fn parse_cookie_header(raw: &str) -> HashMap<String, String> {
    let mut cookies = HashMap::new();
    for part in raw.split(';') {
        let trimmed = part.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Some((raw_name, raw_val)) = trimmed.split_once('=') else {
            continue;
        };
        let name = raw_name.trim();
        if name.is_empty() {
            continue;
        }
        let unquoted = strip_optional_quotes(raw_val.trim());
        let decoded = if unquoted.contains('%') {
            urlencoding::decode(unquoted)
                .map(Cow::into_owned)
                .unwrap_or_else(|_| unquoted.to_string())
        } else {
            unquoted.to_string()
        };
        cookies.entry(name.to_string()).or_insert(decoded);
    }
    cookies
}

/// Extracts an access token from request headers with strict precedence:
/// 1. `Authorization: Bearer <token>`
/// 2. `sf_at` cookie
/// 3. Legacy `access_token` or `token` cookie
pub fn extract_access_token_from_headers(headers: &HeaderMap) -> Option<(String, AuthTokenSource)> {
    if let Some(auth) = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
    {
        if let Some(token) = strip_bearer_prefix(auth) {
            let trimmed = token.trim();
            if !trimmed.is_empty() {
                return Some((trimmed.to_string(), AuthTokenSource::Bearer));
            }
        }
    }

    let cookies = collect_cookies(headers);

    if let Some(val) = cookies.get(ACCESS_COOKIE).filter(|v| !v.trim().is_empty()) {
        return Some((val.trim().to_string(), AuthTokenSource::Cookie));
    }

    for legacy_name in LEGACY_ACCESS_COOKIES {
        if let Some(val) = cookies.get(*legacy_name).filter(|v| !v.trim().is_empty()) {
            return Some((val.trim().to_string(), AuthTokenSource::LegacyCookie));
        }
    }

    None
}

/// Constant-time double-submit CSRF check comparing the `sf_csrf` cookie
/// against the `x-csrf-token` request header.
pub fn csrf_matches(headers: &HeaderMap) -> bool {
    let Some(header_val) = headers
        .get(CSRF_HEADER)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|v| !v.is_empty())
    else {
        return false;
    };

    let cookies = collect_cookies(headers);
    let Some(cookie_val) = cookies
        .get(CSRF_COOKIE)
        .map(String::as_str)
        .map(str::trim)
        .filter(|v| !v.is_empty())
    else {
        return false;
    };

    constant_time_eq(cookie_val.as_bytes(), header_val.as_bytes())
}

/// Builds the `Set-Cookie` header values for a newly minted browser session:
/// `sf_at` (HttpOnly), `sf_rt` (HttpOnly, scoped to `/{api_prefix}/auth`),
/// and `sf_csrf` (JS-readable for double-submit CSRF protection).
pub fn build_session_set_cookies(
    access_token: &str,
    refresh_token: &str,
    csrf_token: &str,
    access_max_age_secs: i64,
    refresh_max_age_secs: i64,
    api_prefix: &str,
    secure: bool,
) -> Vec<String> {
    let refresh_path = refresh_cookie_path(api_prefix);
    let access_age = access_max_age_secs.max(0);
    let refresh_age = refresh_max_age_secs.max(0);

    vec![
        format_set_cookie(ACCESS_COOKIE, access_token, "/", access_age, true, secure),
        format_set_cookie(
            REFRESH_COOKIE,
            refresh_token,
            &refresh_path,
            refresh_age,
            true,
            secure,
        ),
        format_set_cookie(CSRF_COOKIE, csrf_token, "/", refresh_age, false, secure),
    ]
}

/// Builds `Set-Cookie` header values that expire `sf_at`, `sf_rt`, and `sf_csrf`.
pub fn build_clear_session_cookies(api_prefix: &str, secure: bool) -> Vec<String> {
    let refresh_path = refresh_cookie_path(api_prefix);

    vec![
        format_clear_cookie(ACCESS_COOKIE, "/", true, secure),
        format_clear_cookie(REFRESH_COOKIE, &refresh_path, true, secure),
        format_clear_cookie(CSRF_COOKIE, "/", false, secure),
    ]
}

/// Generates a fresh 256-bit hex CSRF token.
pub fn generate_csrf_token() -> String {
    random_hex(CSRF_TOKEN_BYTES)
}

/// Returns whether session cookies should carry the `Secure` attribute for this config.
pub fn should_use_secure_cookies(config: &AppConfig) -> bool {
    config.is_production()
        || config.api_url.starts_with("https://")
        || config.frontend_url.starts_with("https://")
}

/// Router mounting `GET /auth/csrf` to issue a fresh double-submit CSRF cookie.
pub fn csrf_router() -> Router<AppState> {
    Router::new().route("/auth/csrf", get(issue_csrf_token))
}

async fn issue_csrf_token(
    State(state): State<AppState>,
) -> AppResult<(HeaderMap, ApiResponse<Value>)> {
    let csrf_token = generate_csrf_token();
    let secure = should_use_secure_cookies(&state.config);
    let max_age = state.config.jwt_refresh_expires_secs.max(0);
    let set_cookie = format_set_cookie(CSRF_COOKIE, &csrf_token, "/", max_age, false, secure);

    let mut headers = HeaderMap::new();
    let cookie_header = HeaderValue::from_str(&set_cookie)
        .map_err(|err| AppError::Internal(anyhow::anyhow!("Invalid Set-Cookie header: {err}")))?;
    let csrf_header_val = HeaderValue::from_str(&csrf_token)
        .map_err(|err| AppError::Internal(anyhow::anyhow!("Invalid CSRF header value: {err}")))?;

    headers.insert(header::SET_COOKIE, cookie_header);
    headers.insert(HeaderName::from_static(CSRF_HEADER), csrf_header_val);

    Ok((
        headers,
        ApiResponse::ok(serde_json::json!({ "csrfToken": csrf_token })),
    ))
}

fn collect_cookies(headers: &HeaderMap) -> HashMap<String, String> {
    let mut merged = HashMap::new();
    for header_val in headers.get_all(header::COOKIE) {
        if let Ok(raw) = header_val.to_str() {
            for (k, v) in parse_cookie_header(raw) {
                merged.entry(k).or_insert(v);
            }
        }
    }
    merged
}

fn strip_bearer_prefix(auth_header: &str) -> Option<&str> {
    let trimmed = auth_header.trim_start();
    if trimmed.len() >= 7
        && trimmed.is_char_boundary(7)
        && trimmed[..7].eq_ignore_ascii_case("bearer ")
    {
        Some(&trimmed[7..])
    } else {
        None
    }
}

fn strip_optional_quotes(s: &str) -> &str {
    if s.len() >= 2 && s.starts_with('"') && s.ends_with('"') {
        &s[1..s.len() - 1]
    } else {
        s
    }
}

fn refresh_cookie_path(api_prefix: &str) -> String {
    let trimmed = api_prefix.trim().trim_matches('/');
    if trimmed.is_empty() {
        "/auth".to_string()
    } else {
        format!("/{trimmed}/auth")
    }
}

fn sanitize_cookie_value(raw: &str) -> String {
    raw.chars()
        .filter(|&c| c != '\r' && c != '\n' && c != ';')
        .collect()
}

fn format_set_cookie(
    name: &str,
    value: &str,
    path: &str,
    max_age_secs: i64,
    http_only: bool,
    secure: bool,
) -> String {
    let safe_val = sanitize_cookie_value(value);
    let mut out = format!("{name}={safe_val}; Path={path}; Max-Age={max_age_secs}");
    if http_only {
        out.push_str("; HttpOnly");
    }
    out.push_str("; SameSite=Lax");
    if secure {
        out.push_str("; Secure");
    }
    out
}

fn format_clear_cookie(name: &str, path: &str, http_only: bool, secure: bool) -> String {
    let mut out = format!("{name}=; Path={path}; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT");
    if http_only {
        out.push_str("; HttpOnly");
    }
    out.push_str("; SameSite=Lax");
    if secure {
        out.push_str("; Secure");
    }
    out
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    std::hint::black_box(diff) == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_cookie_header_with_quotes_encoding_and_precedence() {
        let parsed = parse_cookie_header(
            "sf_at=jwt.part1.part2; sf_csrf=\"abc123\"; encoded=hello%20world; sf_at=duplicate; malformed; =emptykey",
        );
        assert_eq!(
            parsed.get(ACCESS_COOKIE).map(String::as_str),
            Some("jwt.part1.part2")
        );
        assert_eq!(parsed.get(CSRF_COOKIE).map(String::as_str), Some("abc123"));
        assert_eq!(
            parsed.get("encoded").map(String::as_str),
            Some("hello world")
        );
        assert_eq!(parsed.len(), 3);
    }

    #[test]
    fn extracts_access_token_with_bearer_precedence_over_cookies() {
        let mut headers = HeaderMap::new();
        headers.insert(
            header::AUTHORIZATION,
            HeaderValue::from_static("Bearer bearer-tok"),
        );
        headers.insert(
            header::COOKIE,
            HeaderValue::from_static("sf_at=cookie-tok; access_token=legacy-tok"),
        );
        assert_eq!(
            extract_access_token_from_headers(&headers),
            Some(("bearer-tok".to_string(), AuthTokenSource::Bearer))
        );

        // Without Authorization header, sf_at wins over legacy access_token.
        headers.remove(header::AUTHORIZATION);
        assert_eq!(
            extract_access_token_from_headers(&headers),
            Some(("cookie-tok".to_string(), AuthTokenSource::Cookie))
        );

        // Without sf_at, falls back to legacy access_token / token.
        headers.insert(
            header::COOKIE,
            HeaderValue::from_static("access_token=legacy-tok"),
        );
        assert_eq!(
            extract_access_token_from_headers(&headers),
            Some(("legacy-tok".to_string(), AuthTokenSource::LegacyCookie))
        );

        headers.insert(header::COOKIE, HeaderValue::from_static("token=old-tok"));
        assert_eq!(
            extract_access_token_from_headers(&headers),
            Some(("old-tok".to_string(), AuthTokenSource::LegacyCookie))
        );

        headers.clear();
        assert_eq!(extract_access_token_from_headers(&headers), None);
    }

    #[test]
    fn verifies_csrf_double_submit_in_constant_time() {
        let mut headers = HeaderMap::new();
        headers.insert(header::COOKIE, HeaderValue::from_static("sf_csrf=tok-999"));
        headers.insert(
            HeaderName::from_static(CSRF_HEADER),
            HeaderValue::from_static("tok-999"),
        );
        assert!(csrf_matches(&headers));

        // Mismatch must fail.
        headers.insert(
            HeaderName::from_static(CSRF_HEADER),
            HeaderValue::from_static("tok-998"),
        );
        assert!(!csrf_matches(&headers));

        // Length mismatch must fail.
        headers.insert(
            HeaderName::from_static(CSRF_HEADER),
            HeaderValue::from_static("tok-9999"),
        );
        assert!(!csrf_matches(&headers));

        // Missing header or cookie must fail.
        headers.remove(HeaderName::from_static(CSRF_HEADER));
        assert!(!csrf_matches(&headers));

        headers.insert(
            HeaderName::from_static(CSRF_HEADER),
            HeaderValue::from_static("tok-999"),
        );
        headers.remove(header::COOKIE);
        assert!(!csrf_matches(&headers));
    }

    #[test]
    fn builds_session_and_clear_set_cookie_headers_with_expected_attributes() {
        let cookies = build_session_set_cookies(
            "at-value",
            "rt-value",
            "csrf-value",
            900,
            2_592_000,
            "api/v1",
            true,
        );
        assert_eq!(cookies.len(), 3);

        assert_eq!(
            cookies[0],
            "sf_at=at-value; Path=/; Max-Age=900; HttpOnly; SameSite=Lax; Secure"
        );
        assert_eq!(
            cookies[1],
            "sf_rt=rt-value; Path=/api/v1/auth; Max-Age=2592000; HttpOnly; SameSite=Lax; Secure"
        );
        assert_eq!(
            cookies[2],
            "sf_csrf=csrf-value; Path=/; Max-Age=2592000; SameSite=Lax; Secure"
        );
        assert!(!cookies[2].contains("HttpOnly"));

        // Non-secure dev cookies omit Secure flag.
        let dev_cookies = build_session_set_cookies("at", "rt", "csrf", 60, 120, "/api/v1/", false);
        assert!(dev_cookies.iter().all(|c| !c.contains("Secure")));
        assert!(dev_cookies[1].contains("Path=/api/v1/auth"));

        // Empty prefix scopes refresh cookie to /auth.
        let empty_prefix_cookies =
            build_session_set_cookies("at", "rt", "csrf", 60, 120, "", false);
        assert!(empty_prefix_cookies[1].contains("Path=/auth;"));

        // Clear cookies expire with Max-Age=0 and matching paths.
        let cleared = build_clear_session_cookies("api/v1", true);
        assert_eq!(cleared.len(), 3);
        assert!(cleared[0].starts_with("sf_at=; Path=/; Max-Age=0;"));
        assert!(cleared[0].contains("HttpOnly; SameSite=Lax; Secure"));
        assert!(cleared[1].starts_with("sf_rt=; Path=/api/v1/auth; Max-Age=0;"));
        assert!(cleared[1].contains("HttpOnly; SameSite=Lax; Secure"));
        assert!(cleared[2].starts_with("sf_csrf=; Path=/; Max-Age=0;"));
        assert!(!cleared[2].contains("HttpOnly"));
        assert!(cleared[2].contains("SameSite=Lax; Secure"));
    }

    #[test]
    fn generates_distinct_256_bit_hex_csrf_tokens() {
        let t1 = generate_csrf_token();
        let t2 = generate_csrf_token();
        assert_eq!(t1.len(), 64);
        assert_eq!(t2.len(), 64);
        assert!(t1.bytes().all(|b| b.is_ascii_hexdigit()));
        assert_ne!(t1, t2);
    }
}
