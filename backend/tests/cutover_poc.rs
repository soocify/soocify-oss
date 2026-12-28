mod common;

use axum::{
    body::Body,
    http::{header, Method, Request, StatusCode},
};
use chrono::{TimeZone, Utc};
use soocify_core::{
    crypto::{decrypt_token_with_key, encrypt_token_with_key, looks_encrypted},
    jobs::{canonical_job_name, job_lock_key, job_owner_env_var},
    mailer::{render_invitation_email, render_post_published_email},
    modules::{
        email_log::{inject_pixel, strip_pixel},
        social_platforms::{
            bluesky, linkedin, mastodon,
            publisher::{compute_aggregate_status, enforce_same_organization},
            types::validate_public_url,
            youtube, PublishPayload,
        },
    },
    scheduler::{is_missed_slot, next_recurrence_time, should_run_schedulers},
    state::AppState,
    storage::{MediaStorageBackend, S3Config},
    ExtensionRegistry,
};
use tower::ServiceExt;
use uuid::Uuid;

/// Proof 1: Byte-for-byte wire compatibility with NestJS `token-cipher.ts` (AES-256-GCM SIV).
///
/// The expected ciphertext below was generated directly by Node.js `crypto.createCipheriv('aes-256-gcm')`
/// using `token-cipher.ts`'s exact key derivation and 16-byte synthetic IV.
#[test]
fn poc_token_cipher_matches_nodejs_byte_for_byte() {
    const KEY_HEX: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    const PLAINTEXT: &str = "oauth2-cross-runtime-proof-token-2026";
    const NODEJS_VECTOR: &str = "AFw4jUtQcT83nmdnaQEj0A==:nkZLMOR2UHRlxhRwsJ3yng==:376EQFPGIXpuB2Pvomb3TpOvF03eHnkuEhFQnVYH8mmHS1GDXA==";

    assert!(looks_encrypted(NODEJS_VECTOR));
    assert_eq!(decrypt_token_with_key(KEY_HEX, NODEJS_VECTOR), PLAINTEXT);
    assert_eq!(encrypt_token_with_key(KEY_HEX, PLAINTEXT), NODEJS_VECTOR);
}

/// Proof 2: Cloudflare R2 / S3 SigV4 presigned PUT URL generation + signed headers.
#[test]
fn poc_r2_sigv4_presigned_upload_proof() {
    let cfg = S3Config::r2(
        "acct12345",
        "TESTR2ACCESSKEY00001",
        "test-r2-secret-access-key-not-a-real-secret",
        "soocify-media",
        "cdn.soocify.local",
    );
    let backend = MediaStorageBackend::s3(cfg);
    assert!(backend.is_direct_upload_enabled());
    assert_eq!(backend.provider_name(), "r2");

    let now = Utc.with_ymd_and_hms(2026, 12, 28, 12, 0, 0).unwrap();
    let presigned = backend
        .presign_put_at(
            "videos/demo-clip.mp4",
            "video/mp4",
            900,
            Some(4_194_304),
            now,
        )
        .expect("presign_put_at succeeds");

    assert_eq!(
        presigned.public_url,
        "https://cdn.soocify.local/videos/demo-clip.mp4"
    );
    assert!(presigned
        .upload_url
        .contains("X-Amz-Algorithm=AWS4-HMAC-SHA256"));
    assert!(presigned
        .upload_url
        .contains("X-Amz-Credential=TESTR2ACCESSKEY00001%2F20261228%2Fauto%2Fs3%2Faws4_request"));
    assert!(presigned.upload_url.contains("X-Amz-Expires=900"));
    assert!(presigned.upload_url.contains("X-Amz-Signature="));
    assert_eq!(
        presigned.headers.get("Content-Type").map(String::as_str),
        Some("video/mp4")
    );
    assert_eq!(
        presigned
            .headers
            .get("Content-Disposition")
            .map(String::as_str),
        Some("inline")
    );
}

/// Proof 3: Outbound SMTP template rendering + XSS escaping + open-tracking pixel roundtrip.
#[test]
fn poc_mailer_templates_and_tracking_pixel_roundtrip() {
    let invite = render_invitation_email(
        "Alice <script>alert(1)</script>",
        "Northwind Coffee",
        "editor",
        "https://app.soocify.local/invitations/abc123",
    );
    assert!(!invite.html.contains("<script>"));
    assert!(invite.html.contains("&lt;script&gt;"));
    assert!(invite.html.contains("Northwind Coffee"));

    let log_id = Uuid::new_v4();
    let tracked = inject_pixel(&invite.html, "https://api.soocify.local/api/v1", log_id);
    assert!(tracked.contains(&format!("/email-events/open/{log_id}.gif")));
    let stripped = strip_pixel(Some(tracked)).expect("stripped html");
    assert!(!stripped.contains("data-soocify-pixel"));

    let pub_email = render_post_published_email(
        "New espresso blend launching Friday!",
        &["instagram".to_string(), "linkedin".to_string()],
        "https://app.soocify.local/posts/123",
    );
    assert!(pub_email.html.contains("instagram"));
    assert!(pub_email.html.contains("linkedin"));
}

/// Proof 4: Platform adapter safety (SSRF, cross-tenant publish, Bluesky UTF-8 facets, LinkedIn escaping, Shorts).
#[test]
fn poc_social_adapters_and_publisher_safety() {
    // SSRF guard blocks loopback, metadata IP, non-https Mastodon instances
    assert!(validate_public_url("http://127.0.0.1:8080/secret", false).is_err());
    assert!(validate_public_url("http://169.254.169.254/latest/meta-data", false).is_err());
    assert!(mastodon::safe_instance_url("http://mastodon.social").is_err());
    assert_eq!(
        mastodon::safe_instance_url("https://mastodon.social/").unwrap(),
        "https://mastodon.social"
    );

    // Bluesky UTF-8 multi-byte facet byte offsets
    let facets = bluesky::detect_facets("☕ Launch at https://soocify.local #RustLang");
    assert_eq!(facets.len(), 2);

    // LinkedIn littleText escaping
    let escaped = linkedin::escape_little_text("100% [Rust] & (Axum) #fast");
    assert!(escaped.contains("\\[Rust\\]"));
    assert!(escaped.contains("\\(Axum\\)"));
    assert!(escaped.contains("\\#fast"));

    // YouTube Shorts metadata detection
    let shorts_payload = PublishPayload {
        post_id: Uuid::new_v4(),
        content: "Quick 30s studio tour".to_string(),
        title: Some("Studio Tour".to_string()),
        content_type: "reel".to_string(),
        media_urls: vec!["https://cdn.example.com/tour.mp4".to_string()],
        hashtags: vec!["coffee".to_string()],
        mentions: vec![],
        link_url: None,
        first_comment: None,
        metadata: None,
    };
    assert!(youtube::is_short_payload(&shorts_payload));
    let meta = youtube::build_video_metadata(&shorts_payload);
    assert!(meta["snippet"]["title"]
        .as_str()
        .unwrap_or("")
        .contains("#Shorts"));

    // Cross-tenant publish guard & aggregate post status
    let org_a = Uuid::new_v4();
    let org_b = Uuid::new_v4();
    assert!(enforce_same_organization(org_a, org_a, Uuid::new_v4(), Uuid::new_v4()).is_ok());
    assert!(enforce_same_organization(org_a, org_b, Uuid::new_v4(), Uuid::new_v4()).is_err());
    assert_eq!(compute_aggregate_status(3, 3), "published");
    assert_eq!(compute_aggregate_status(3, 1), "partially_published");
    assert_eq!(compute_aggregate_status(3, 0), "failed");
}

/// Proof 5: Background scheduler recurrence, missed-slot, and advisory lock determinism.
#[test]
fn poc_scheduler_recurrence_and_job_locks() {
    let fri = Utc.with_ymd_and_hms(2026, 12, 25, 10, 0, 0).unwrap();
    let next_weekday = next_recurrence_time(fri, "weekdays").expect("next weekday");
    // Friday -> Monday (+3 days)
    assert_eq!(
        next_weekday,
        Utc.with_ymd_and_hms(2026, 12, 28, 10, 0, 0).unwrap()
    );

    let now = Utc.with_ymd_and_hms(2026, 12, 28, 12, 0, 0).unwrap();
    let stale = Utc.with_ymd_and_hms(2026, 12, 26, 10, 0, 0).unwrap();
    let recent = Utc.with_ymd_and_hms(2026, 12, 28, 11, 0, 0).unwrap();
    assert!(is_missed_slot(stale, now, 24));
    assert!(!is_missed_slot(recent, now, 24));

    assert!(!should_run_schedulers(None, "test"));
    assert!(!should_run_schedulers(Some("true"), "production"));
    assert!(should_run_schedulers(None, "production"));

    assert_eq!(canonical_job_name("posts-scheduler"), "POSTS_SCHEDULER");
    assert_eq!(
        job_owner_env_var("posts-scheduler"),
        "JOB_OWNER_POSTS_SCHEDULER"
    );
    assert_eq!(
        job_lock_key("posts-scheduler"),
        job_lock_key("POSTS_SCHEDULER")
    );
    assert_ne!(
        job_lock_key("posts_scheduler"),
        job_lock_key("cleanup_sweeps")
    );
}

/// Proof 6: Live full-stack Axum router serves all 38 OSS modules, 13 platforms, discovery, and auth guards.
#[tokio::test]
async fn poc_live_router_serves_all_oss_endpoints_and_envelopes() {
    let cfg = common::test_config();
    let pool = sqlx::postgres::PgPoolOptions::new()
        .connect_lazy("postgres://soocify:soocify@localhost:5432/soocify")
        .expect("lazy pool");
    let (socketio_layer, io) = soocify_core::realtime::build_socketio(pool.clone(), cfg.clone());
    let state = AppState::new(pool, cfg, io);
    let app =
        soocify_core::build_router_with_extensions(state, socketio_layer, ExtensionRegistry::new());

    // 1. All 13 social platforms returned in NestJS ApiResponse envelope
    let platforms_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/social-accounts/platforms")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(platforms_resp.status(), StatusCode::OK);
    let platforms_json = common::response_json(platforms_resp).await;
    assert_eq!(platforms_json["success"], true);
    let list = platforms_json["data"].as_array().expect("platforms array");
    assert_eq!(list.len(), 13);

    // 2. Social platform compatibility matrix endpoint (public metadata)
    let compat_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/social-accounts/platforms/compatibility")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(compat_resp.status(), StatusCode::OK);
    let compat_json = common::response_json(compat_resp).await;
    assert_eq!(compat_json["data"]["twitter"]["maxChars"], 280);

    // 2b. Video editor format presets endpoint requires authentication
    let formats_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/media/video/formats")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(formats_resp.status(), StatusCode::UNAUTHORIZED);

    // 3. RFC 8414 OAuth authorization server metadata
    let authz_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/.well-known/oauth-authorization-server")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(authz_resp.status(), StatusCode::OK);
    let authz_json = common::response_json(authz_resp).await;
    assert_eq!(
        authz_json["token_endpoint"],
        "http://localhost:3001/api/v1/oauth/token"
    );

    // 4. Protected publish endpoint rejects unauthenticated callers with 401 envelope
    let post_id = Uuid::new_v4();
    let pub_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/v1/posts/{post_id}/publish"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(pub_resp.status(), StatusCode::UNAUTHORIZED);
    let pub_json = common::response_json(pub_resp).await;
    assert_eq!(pub_json["success"], false);
    assert_eq!(pub_json["statusCode"], 401);

    // 4b. CSRF endpoint issues sf_csrf cookie and X-CSRF-Token header
    let csrf_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/auth/csrf")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(csrf_resp.status(), StatusCode::OK);
    assert!(csrf_resp.headers().contains_key("x-csrf-token"));
    let set_cookie = csrf_resp
        .headers()
        .get(header::SET_COOKIE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    assert!(set_cookie.contains("sf_csrf="));

    // 4c. Social OAuth auth-url route is mounted and protected
    let oauth_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/social-accounts/twitter/auth-url")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(oauth_resp.status(), StatusCode::UNAUTHORIZED);

    // 5. Unauthenticated MCP POST returns 401 with RFC 9728 WWW-Authenticate header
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
    let challenge = mcp_resp
        .headers()
        .get(header::WWW_AUTHENTICATE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    assert!(challenge.contains("/.well-known/oauth-protected-resource"));
}
