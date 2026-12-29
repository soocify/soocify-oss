mod common;

use axum::{
    body::Body,
    http::{header, HeaderMap, HeaderName, HeaderValue, Method, Request, StatusCode},
    Router,
};
use soocify_core::{
    auth::{
        cookies::{csrf_matches, CSRF_COOKIE, CSRF_HEADER},
        mint_tokens,
    },
    config::AppConfig,
    state::AppState,
    ExtensionRegistry,
};
use tower::ServiceExt;
use uuid::Uuid;

fn build_offline_router(cfg: AppConfig) -> Router {
    let pool = sqlx::postgres::PgPoolOptions::new()
        .connect_lazy("postgres://soocify:soocify@localhost:5432/soocify")
        .expect("lazy postgres pool");
    let (socketio_layer, io) = soocify_core::realtime::build_socketio(pool.clone(), cfg.clone());
    let state = AppState::new(pool, cfg, io);
    soocify_core::build_router_with_extensions(state, socketio_layer, ExtensionRegistry::new())
}

fn production_config() -> AppConfig {
    let mut cfg = common::test_config();
    cfg.node_env = "production".into();
    cfg.api_url = "https://api.soocify.example".into();
    cfg.frontend_url = "https://app.soocify.example".into();
    cfg.cors_origins = vec!["https://app.soocify.example".into()];
    cfg
}

#[tokio::test]
async fn security_headers_are_set_on_router_responses() {
    let app = build_offline_router(common::test_config());

    for uri in ["/api/v1/auth/csrf", "/.well-known/oauth-protected-resource"] {
        let resp = app
            .clone()
            .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK, "expected 200 for {uri}");

        assert_eq!(
            resp.headers()
                .get("x-content-type-options")
                .and_then(|v| v.to_str().ok()),
            Some("nosniff"),
            "missing nosniff header on {uri}"
        );
        assert_eq!(
            resp.headers()
                .get("x-frame-options")
                .and_then(|v| v.to_str().ok()),
            Some("DENY"),
            "missing DENY frame header on {uri}"
        );
        assert_eq!(
            resp.headers()
                .get("referrer-policy")
                .and_then(|v| v.to_str().ok()),
            Some("strict-origin-when-cross-origin"),
            "missing referrer-policy header on {uri}"
        );
    }
}

#[tokio::test]
async fn cors_preflight_enforces_origin_allowlist() {
    // Allowed localhost origin in test/dev mode receives CORS allow headers + credentials.
    let dev_app = build_offline_router(common::test_config());
    let allowed_resp = dev_app
        .oneshot(
            Request::builder()
                .method(Method::OPTIONS)
                .uri("/api/v1/auth/login")
                .header(header::ORIGIN, "http://localhost:3000")
                .header(header::ACCESS_CONTROL_REQUEST_METHOD, "POST")
                .header(
                    header::ACCESS_CONTROL_REQUEST_HEADERS,
                    "content-type,authorization,x-csrf-token",
                )
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(
        allowed_resp
            .headers()
            .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
            .and_then(|v| v.to_str().ok()),
        Some("http://localhost:3000")
    );
    assert_eq!(
        allowed_resp
            .headers()
            .get(header::ACCESS_CONTROL_ALLOW_CREDENTIALS)
            .and_then(|v| v.to_str().ok()),
        Some("true")
    );

    // Production mode rejects untrusted origins and allows only configured origins.
    let prod_app = build_offline_router(production_config());

    let evil_resp = prod_app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::OPTIONS)
                .uri("/api/v1/auth/login")
                .header(header::ORIGIN, "https://evil.example.com")
                .header(header::ACCESS_CONTROL_REQUEST_METHOD, "POST")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert!(
        evil_resp
            .headers()
            .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
            .is_none(),
        "untrusted origin must not receive Access-Control-Allow-Origin"
    );

    let prod_allowed_resp = prod_app
        .oneshot(
            Request::builder()
                .method(Method::OPTIONS)
                .uri("/api/v1/auth/login")
                .header(header::ORIGIN, "https://app.soocify.example")
                .header(header::ACCESS_CONTROL_REQUEST_METHOD, "POST")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(
        prod_allowed_resp
            .headers()
            .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
            .and_then(|v| v.to_str().ok()),
        Some("https://app.soocify.example")
    );
    assert_eq!(
        prod_allowed_resp
            .headers()
            .get(header::ACCESS_CONTROL_ALLOW_CREDENTIALS)
            .and_then(|v| v.to_str().ok()),
        Some("true")
    );
}

#[tokio::test]
async fn openapi_docs_visible_in_test_and_hidden_in_production() {
    let test_app = build_offline_router(common::test_config());
    let spec_resp = test_app
        .oneshot(
            Request::builder()
                .uri("/api/docs/openapi.json")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(spec_resp.status(), StatusCode::OK);
    let spec_json = common::response_json(spec_resp).await;
    assert!(spec_json["openapi"].is_string());
    assert!(spec_json["paths"].is_object());

    let prod_app = build_offline_router(production_config());
    for docs_path in ["/api/docs/openapi.json", "/api/docs"] {
        let resp = prod_app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(docs_path)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            resp.status(),
            StatusCode::NOT_FOUND,
            "{docs_path} must return 404 in production mode"
        );
    }
}

#[tokio::test]
async fn unauthenticated_requests_are_rejected_across_protected_modules() {
    let app = build_offline_router(common::test_config());

    let protected_get_routes = [
        "/api/v1/auth/me",
        "/api/v1/me/bootstrap",
        "/api/v1/posts",
        "/api/v1/clients",
        "/api/v1/social-accounts",
        "/api/v1/social-sets",
        "/api/v1/content-categories",
        "/api/v1/links",
        "/api/v1/media/library",
        "/api/v1/media/storage",
        "/api/v1/inbox/threads",
        "/api/v1/analytics",
        "/api/v1/analytics/dashboard",
        "/api/v1/notifications",
        "/api/v1/developer/keys",
        "/api/v1/developer/webhooks",
        "/api/v1/ai/providers",
        "/api/v1/ads/platforms",
        "/api/v1/discord/status",
        "/api/v1/discord/servers",
        "/api/v1/users",
        "/api/v1/invitations",
        "/api/v1/v1/ping",
    ];

    for route in protected_get_routes {
        let resp = app
            .clone()
            .oneshot(Request::builder().uri(route).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(
            resp.status(),
            StatusCode::UNAUTHORIZED,
            "expected 401 UNAUTHORIZED for unauthenticated GET {route}"
        );
        let body = common::response_json(resp).await;
        assert_eq!(body["success"], false, "expected success=false for {route}");
        assert_eq!(
            body["statusCode"], 401,
            "expected statusCode=401 for {route}"
        );
    }

    // MCP JSON-RPC POST endpoint must also reject unauthenticated callers with 401 + challenge.
    let mcp_resp = app
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/mcp")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(r#"{"jsonrpc":"2.0","id":1,"method":"ping"}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(mcp_resp.status(), StatusCode::UNAUTHORIZED);
    let www_auth = mcp_resp
        .headers()
        .get(header::WWW_AUTHENTICATE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    assert!(www_auth.contains("/.well-known/oauth-protected-resource"));
    let mcp_body = common::response_json(mcp_resp).await;
    assert_eq!(mcp_body["jsonrpc"], "2.0");
    assert_eq!(mcp_body["error"]["code"], -32001);
}

#[tokio::test]
async fn csrf_endpoint_issues_valid_double_submit_cookie_and_header() {
    let app = build_offline_router(common::test_config());

    let resp = app
        .oneshot(
            Request::builder()
                .uri("/api/v1/auth/csrf")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);

    let set_cookie = resp
        .headers()
        .get(header::SET_COOKIE)
        .and_then(|v| v.to_str().ok())
        .expect("Set-Cookie header")
        .to_string();
    let header_token = resp
        .headers()
        .get(CSRF_HEADER)
        .and_then(|v| v.to_str().ok())
        .expect("x-csrf-token header")
        .to_string();

    let json = common::response_json(resp).await;
    assert_eq!(json["success"], true);
    let body_token = json["data"]["csrfToken"]
        .as_str()
        .expect("data.csrfToken string");

    assert!(!body_token.is_empty());
    assert_eq!(header_token, body_token);
    assert!(set_cookie.starts_with(&format!("{CSRF_COOKIE}={body_token};")));
    assert!(set_cookie.contains("SameSite=Lax"));
    assert!(
        !set_cookie.contains("HttpOnly"),
        "sf_csrf must be readable by frontend JS for double-submit protection"
    );

    // Verify csrf_matches accepts matching cookie + header and rejects mismatches.
    let mut valid_headers = HeaderMap::new();
    valid_headers.insert(
        header::COOKIE,
        HeaderValue::from_str(&format!("{CSRF_COOKIE}={body_token}")).unwrap(),
    );
    valid_headers.insert(
        HeaderName::from_static(CSRF_HEADER),
        HeaderValue::from_str(&header_token).unwrap(),
    );
    assert!(csrf_matches(&valid_headers));

    let mut forged_headers = HeaderMap::new();
    forged_headers.insert(
        header::COOKIE,
        HeaderValue::from_str(&format!("{CSRF_COOKIE}={body_token}")).unwrap(),
    );
    forged_headers.insert(
        HeaderName::from_static(CSRF_HEADER),
        HeaderValue::from_static("tampered-csrf-token"),
    );
    assert!(!csrf_matches(&forged_headers));
}

#[tokio::test]
async fn invalid_and_tampered_jwt_bearer_or_cookie_are_rejected() {
    let cfg = common::test_config();
    let app = build_offline_router(cfg.clone());

    // Mint a valid pair, then tamper with the access token signature and also try a refresh token.
    let (valid_access, refresh_token) = mint_tokens(
        &cfg,
        Uuid::new_v4(),
        "security@soocify.local",
        Uuid::new_v4(),
        "admin",
    )
    .expect("mint_tokens");

    let mut wrong_secret_cfg = cfg;
    wrong_secret_cfg.jwt_secret = "completely-different-signing-secret-32-bytes!".into();
    let (wrong_secret_access, _) = mint_tokens(
        &wrong_secret_cfg,
        Uuid::new_v4(),
        "security@soocify.local",
        Uuid::new_v4(),
        "admin",
    )
    .expect("mint_tokens wrong secret");

    let last_char = if valid_access.ends_with('a') {
        'b'
    } else {
        'a'
    };
    let tampered_access = format!("{}{last_char}", &valid_access[..valid_access.len() - 1]);

    for bearer in [
        "not-even-a-jwt",
        "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJmYWtlIn0.bad",
        tampered_access.as_str(),
        wrong_secret_access.as_str(),
        refresh_token.as_str(),
    ] {
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/auth/me")
                    .header(header::AUTHORIZATION, format!("Bearer {bearer}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            resp.status(),
            StatusCode::UNAUTHORIZED,
            "invalid Bearer token must return 401"
        );
        let body = common::response_json(resp).await;
        assert_eq!(body["success"], false);
        assert_eq!(body["statusCode"], 401);
    }

    // Invalid sf_at cookie must also return 401 UNAUTHORIZED.
    for cookie_val in ["sf_at=not-a-jwt", &format!("sf_at={tampered_access}")] {
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/auth/me")
                    .header(header::COOKIE, cookie_val)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            resp.status(),
            StatusCode::UNAUTHORIZED,
            "invalid sf_at cookie must return 401"
        );
        let body = common::response_json(resp).await;
        assert_eq!(body["success"], false);
        assert_eq!(body["statusCode"], 401);
    }
}

#[tokio::test]
async fn webhooks_reject_missing_and_forged_signatures() {
    let app = build_offline_router(common::test_config());

    let webhook_cases: &[(&str, &str, &str)] = &[
        (
            "/api/v1/webhooks/meta",
            "x-hub-signature-256",
            "sha256=deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
        ),
        (
            "/api/v1/webhooks/threads",
            "x-hub-signature-256",
            "sha256=0000000000000000000000000000000000000000000000000000000000000000",
        ),
        (
            "/api/v1/webhooks/x",
            "x-twitter-webhooks-signature",
            "sha256=Zm9yZ2VkLXNpZ25hdHVyZQ==",
        ),
        (
            "/api/v1/webhooks/linkedin",
            "x-li-signature",
            "hmacsha256=deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
        ),
        (
            "/api/v1/webhooks/tiktok",
            "tiktok-signature",
            "t=1700000000,s=deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
        ),
    ];

    for &(uri, sig_header, forged_sig) in webhook_cases {
        // 1. Missing signature header -> 403 FORBIDDEN
        let missing_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(uri)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"object":"page","entry":[]}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            missing_resp.status(),
            StatusCode::FORBIDDEN,
            "missing signature must return 403 on {uri}"
        );
        let missing_body = common::response_json(missing_resp).await;
        assert_eq!(missing_body["success"], false);
        assert_eq!(missing_body["statusCode"], 403);

        // 2. Forged signature header -> 403 FORBIDDEN
        let forged_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(uri)
                    .header(header::CONTENT_TYPE, "application/json")
                    .header(sig_header, forged_sig)
                    .body(Body::from(r#"{"object":"page","entry":[]}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            forged_resp.status(),
            StatusCode::FORBIDDEN,
            "forged signature must return 403 on {uri}"
        );
        let forged_body = common::response_json(forged_resp).await;
        assert_eq!(forged_body["success"], false);
        assert_eq!(forged_body["statusCode"], 403);
    }
}

#[tokio::test]
async fn malformed_inputs_return_client_errors_never_500() {
    let app = build_offline_router(common::test_config());

    // Malformed JSON syntax -> 400 BAD_REQUEST (or 422)
    let bad_syntax_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/auth/login")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(r#"{"email": "broken-json""#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert!(
        matches!(
            bad_syntax_resp.status(),
            StatusCode::BAD_REQUEST | StatusCode::UNPROCESSABLE_ENTITY
        ),
        "malformed JSON must return 400/422, got {}",
        bad_syntax_resp.status()
    );

    // Missing required fields -> 422 UNPROCESSABLE_ENTITY (or 400)
    let missing_fields_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/v1/auth/login")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(r#"{}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert!(
        matches!(
            missing_fields_resp.status(),
            StatusCode::BAD_REQUEST | StatusCode::UNPROCESSABLE_ENTITY
        ),
        "incomplete login JSON must return 400/422, got {}",
        missing_fields_resp.status()
    );

    // Invalid UUID path parameter -> 400 or 401 (never 500)
    let bad_uuid_resp = app
        .oneshot(
            Request::builder()
                .uri("/api/v1/posts/not-a-uuid")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert!(
        matches!(
            bad_uuid_resp.status(),
            StatusCode::BAD_REQUEST | StatusCode::UNAUTHORIZED
        ),
        "invalid UUID path param must return 400 or 401, got {}",
        bad_uuid_resp.status()
    );
}

#[tokio::test]
async fn removed_white_label_routes_return_404() {
    let app = build_offline_router(common::test_config());

    for removed_route in ["/api/v1/system/known-host", "/api/v1/branding"] {
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(removed_route)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            resp.status(),
            StatusCode::NOT_FOUND,
            "removed route {removed_route} must return 404"
        );
    }
}

#[tokio::test]
async fn well_known_soocify_discovery_and_api_version_header() {
    let app = build_offline_router(common::test_config());

    let resp = app
        .oneshot(
            Request::builder()
                .uri("/.well-known/soocify")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(
        resp.headers()
            .get("x-soocify-api-version")
            .and_then(|v| v.to_str().ok()),
        Some("1")
    );
    let cache_control = resp
        .headers()
        .get(header::CACHE_CONTROL)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    assert!(cache_control.contains("max-age="));

    let body = common::response_json(resp).await;
    assert_eq!(body["api_version"], 1);
    assert_eq!(body["edition"], "self-hosted");
    assert_eq!(body["auth"]["password"], true);
    assert!(body["api_url"].as_str().unwrap_or("").ends_with("/api/v1"));
    assert!(body["features"].as_array().is_some_and(|f| !f.is_empty()));
}
