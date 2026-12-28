mod common;

use axum::{http::StatusCode, response::IntoResponse, routing::get, Router};
use soocify_core::{
    error::AppError, openapi::ApiDoc, response::ApiResponse, state::AppState, CoreExtension,
    ExtensionRegistry,
};
use utoipa::OpenApi;

struct DummyEeExtension;

impl CoreExtension for DummyEeExtension {
    fn name(&self) -> &'static str {
        "soocify-ee-stub"
    }

    fn api_routes(&self) -> Router<AppState> {
        Router::new().route("/ee/ping", get(|| async { "pong" }))
    }
}

#[tokio::test]
async fn api_response_matches_nestjs_envelope() {
    let resp = ApiResponse::created(serde_json::json!({ "id": "123" })).into_response();
    assert_eq!(resp.status(), StatusCode::CREATED);
    let json = common::response_json(resp).await;
    assert_eq!(json["success"], true);
    assert_eq!(json["statusCode"], 201);
    assert_eq!(json["message"], "Success");
    assert_eq!(json["data"]["id"], "123");
}

#[tokio::test]
async fn app_error_matches_nestjs_error_envelope() {
    let resp = AppError::forbidden("Missing permission").into_response();
    assert_eq!(resp.status(), StatusCode::FORBIDDEN);
    let json = common::response_json(resp).await;
    assert_eq!(json["success"], false);
    assert_eq!(json["statusCode"], 403);
    assert_eq!(json["message"], "Missing permission");
    assert!(json["data"].is_null());
}

#[test]
fn openapi_document_includes_core_and_post_routes() {
    let doc = ApiDoc::openapi();
    let json = serde_json::to_value(&doc).unwrap();
    assert_eq!(json["info"]["title"], "Soocify OSS API (Rust)");
    assert!(json["paths"]["/api/v1/system/health"].is_object());
    assert!(json["paths"]["/api/v1/auth/setup-status"].is_object());
    assert!(json["paths"]["/api/v1/auth/login"].is_object());
    assert!(json["paths"]["/api/v1/me/bootstrap"].is_object());
    assert!(json["paths"]["/api/v1/posts"].is_object());
    assert!(json["paths"]["/api/v1/posts/schedule"].is_object());
}

#[test]
fn extension_registry_registers_external_extensions() {
    let mut registry = ExtensionRegistry::new();
    registry.register(DummyEeExtension);
    assert_eq!(registry.names(), vec!["soocify-ee-stub"]);
}

#[tokio::test]
async fn full_router_builds_without_route_conflicts_and_serves_discovery() {
    use axum::{
        body::Body,
        http::{header, Method, Request},
    };
    use tower::ServiceExt;

    let cfg = common::test_config();
    let pool = sqlx::postgres::PgPoolOptions::new()
        .connect_lazy("postgres://soocify:soocify@localhost:5432/soocify")
        .expect("lazy pool");
    let (socketio_layer, io) = soocify_core::realtime::build_socketio(pool.clone(), cfg.clone());
    let state = AppState::new(pool, cfg, io);

    let mut registry = ExtensionRegistry::new();
    registry.register(DummyEeExtension);
    let app = soocify_core::build_router_with_extensions(state, socketio_layer, registry);

    // Verify RFC 9728 well-known discovery endpoint works outside /api/v1
    let discovery_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/.well-known/oauth-protected-resource")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(discovery_resp.status(), StatusCode::OK);
    let discovery_json = common::response_json(discovery_resp).await;
    assert_eq!(
        discovery_json["resource"],
        "http://localhost:3001/api/v1/mcp"
    );

    // Verify unauthenticated POST /api/v1/mcp returns 401 with WWW-Authenticate challenge
    let mcp_resp = app
        .clone()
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

    // Verify extension route mounts cleanly under /api/v1
    let ee_resp = app
        .oneshot(
            Request::builder()
                .uri("/api/v1/ee/ping")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(ee_resp.status(), StatusCode::OK);
}
