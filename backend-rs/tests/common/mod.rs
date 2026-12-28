#![allow(dead_code)]

use axum::{body::Body, response::Response};
use http_body_util::BodyExt;
use soocify_core::config::{AppConfig, DbConfig};

/// Standard unit/integration test configuration (does not touch `.env`).
pub fn test_config() -> AppConfig {
    AppConfig {
        node_env: "test".into(),
        port: 3001,
        api_prefix: "api/v1".into(),
        api_url: "http://localhost:3001".into(),
        frontend_url: "http://localhost:3000".into(),
        cors_origins: vec!["http://localhost:3000".into()],
        db: DbConfig {
            url: None,
            host: "localhost".into(),
            port: 5432,
            username: "soocify".into(),
            password: "soocify".into(),
            database: "soocify".into(),
            ssl: false,
        },
        jwt_secret: "unit-test-access-secret-32-bytes-long!".into(),
        jwt_expires_secs: 3600,
        jwt_refresh_secret: "unit-test-refresh-secret-32-bytes-long!".into(),
        jwt_refresh_expires_secs: 86_400,
        google_client_id: None,
    }
}

/// Collects an Axum response body and parses it as JSON.
pub async fn response_json(resp: Response) -> serde_json::Value {
    let body: Body = resp.into_body();
    let bytes = body.collect().await.unwrap().to_bytes();
    serde_json::from_slice(&bytes).unwrap()
}
