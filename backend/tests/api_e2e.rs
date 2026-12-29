mod common;

use axum::{
    body::Body,
    http::{header, Method, Request, StatusCode},
    response::Response,
    Router,
};
use serde_json::{json, Value};
use soocify_core::{config::AppConfig, db, state::AppState};
use sqlx::PgPool;
use tower::ServiceExt;
use uuid::Uuid;

fn e2e_config() -> AppConfig {
    let mut cfg = AppConfig::from_env().expect("AppConfig::from_env");
    cfg.node_env = "test".into();
    cfg
}

async fn connect_e2e_pool(cfg: &AppConfig) -> PgPool {
    db::connect_pool(&cfg.db, 5)
        .await
        .expect("connect to PostgreSQL for live E2E tests")
}

fn build_live_router(pool: PgPool, cfg: AppConfig) -> Router {
    let (socketio_layer, io) = soocify_core::realtime::build_socketio(pool.clone(), cfg.clone());
    let state = AppState::new(pool, cfg, io);
    soocify_core::build_router(state, socketio_layer)
}

async fn send_json(
    app: &Router,
    method: Method,
    uri: &str,
    bearer: Option<&str>,
    body: Option<Value>,
) -> Response {
    let mut builder = Request::builder().method(method).uri(uri);
    if let Some(token) = bearer {
        builder = builder.header(header::AUTHORIZATION, format!("Bearer {token}"));
    }
    let req = match body {
        Some(payload) => builder
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(payload.to_string()))
            .unwrap(),
        None => builder.body(Body::empty()).unwrap(),
    };
    app.clone().oneshot(req).await.unwrap()
}

/// Ensures baseline template permissions and roles exist even when running against
/// a migrated-only database where `soocify-cli seed` has not been executed yet.
async fn ensure_seed_templates(pool: &PgPool) {
    let perms: &[(&str, &str, &str)] = &[
        ("dashboard", "view", "View Dashboard"),
        ("posts", "read", "Read Posts"),
        ("posts", "write", "Write Posts"),
        ("posts", "update", "Update Posts"),
        ("posts", "delete", "Delete Posts"),
        ("posts", "schedule", "Schedule Posts"),
        ("posts", "publish", "Publish Posts"),
        ("posts", "approve", "Approve Posts"),
        ("categories", "read", "Read Categories"),
        ("categories", "write", "Write Categories"),
        ("categories", "update", "Update Categories"),
        ("categories", "delete", "Delete Categories"),
        ("settings", "read", "Read Settings"),
        ("settings", "update", "Update Settings"),
        ("analytics", "read", "Read Analytics"),
    ];

    for (resource, action, name) in perms {
        sqlx::query(
            r#"
            INSERT INTO permissions (resource, action, name, category, is_active)
            VALUES ($1, $2, $3, 'General', true)
            ON CONFLICT (resource, action) DO NOTHING
            "#,
        )
        .bind(resource)
        .bind(action)
        .bind(name)
        .execute(pool)
        .await
        .expect("seed permission");
    }

    let admin_tpl_exists: Option<(Uuid,)> = sqlx::query_as(
        "SELECT id FROM roles WHERE organization_id IS NULL AND slug = 'admin' LIMIT 1",
    )
    .fetch_optional(pool)
    .await
    .expect("check admin template role");

    if admin_tpl_exists.is_none() {
        sqlx::query(
            r#"
            INSERT INTO roles (organization_id, name, slug, description, base_role, is_system, is_default, sort_order)
            VALUES (NULL, 'Admin', 'admin', 'Full access to this workspace', 'admin'::users_role_enum, true, false, 10)
            "#,
        )
        .execute(pool)
        .await
        .expect("insert admin template role");
    }

    let all_perm_ids: Vec<Uuid> =
        sqlx::query_scalar("SELECT id FROM permissions WHERE is_active = true")
            .fetch_all(pool)
            .await
            .expect("list permissions");

    for perm_id in all_perm_ids {
        let granted: Option<(Uuid,)> = sqlx::query_as(
            "SELECT id FROM role_permissions WHERE role::text = 'admin' AND permission_id = $1 AND organization_id IS NULL LIMIT 1",
        )
        .bind(perm_id)
        .fetch_optional(pool)
        .await
        .expect("check admin role_permission");

        if granted.is_none() {
            sqlx::query(
                r#"
                INSERT INTO role_permissions (role, permission_id, organization_id, is_granted)
                VALUES ('admin'::users_role_enum, $1, NULL, true)
                "#,
            )
            .bind(perm_id)
            .execute(pool)
            .await
            .expect("insert admin role_permission");
        }
    }
}

/// Removes an organization and all of its tenant-scoped data while preserving
/// global seed templates (`permissions`, `account_types`, `sidebar_items`, and
/// `roles`/`role_permissions` where `organization_id IS NULL`).
async fn cleanup_organization(pool: &PgPool, org_id: Uuid) {
    let _ = sqlx::query("DELETE FROM mcp_oauth_tokens WHERE organization_id = $1")
        .bind(org_id)
        .execute(pool)
        .await;
    let _ = sqlx::query("DELETE FROM api_keys WHERE organization_id = $1")
        .bind(org_id)
        .execute(pool)
        .await;
    let _ = sqlx::query("DELETE FROM short_links WHERE organization_id = $1")
        .bind(org_id)
        .execute(pool)
        .await;
    let _ = sqlx::query(
        "DELETE FROM post_platforms WHERE post_id IN (SELECT id FROM posts WHERE organization_id = $1)",
    )
    .bind(org_id)
    .execute(pool)
    .await;
    let _ = sqlx::query(
        "DELETE FROM post_schedules WHERE post_id IN (SELECT id FROM posts WHERE organization_id = $1)",
    )
    .bind(org_id)
    .execute(pool)
    .await;
    let _ = sqlx::query("DELETE FROM posts WHERE organization_id = $1")
        .bind(org_id)
        .execute(pool)
        .await;
    let _ = sqlx::query(
        "DELETE FROM category_time_slots WHERE category_id IN (SELECT id FROM content_categories WHERE organization_id = $1)",
    )
    .bind(org_id)
    .execute(pool)
    .await;
    let _ = sqlx::query("DELETE FROM content_categories WHERE organization_id = $1")
        .bind(org_id)
        .execute(pool)
        .await;
    let _ = sqlx::query(
        "DELETE FROM user_sessions WHERE user_id IN (SELECT id FROM users WHERE organization_id = $1)",
    )
    .bind(org_id)
    .execute(pool)
    .await;
    let _ = sqlx::query("DELETE FROM organization_members WHERE organization_id = $1")
        .bind(org_id)
        .execute(pool)
        .await;
    let _ = sqlx::query("DELETE FROM users WHERE organization_id = $1")
        .bind(org_id)
        .execute(pool)
        .await;
    let _ = sqlx::query("DELETE FROM role_permissions WHERE organization_id = $1")
        .bind(org_id)
        .execute(pool)
        .await;
    let _ = sqlx::query("DELETE FROM roles WHERE organization_id = $1")
        .bind(org_id)
        .execute(pool)
        .await;
    let _ = sqlx::query("DELETE FROM organizations WHERE id = $1")
        .bind(org_id)
        .execute(pool)
        .await;
}

async fn cleanup_all_organizations(pool: &PgPool) {
    let org_ids: Vec<Uuid> = sqlx::query_scalar("SELECT id FROM organizations")
        .fetch_all(pool)
        .await
        .expect("list existing organizations");
    for org_id in org_ids {
        cleanup_organization(pool, org_id).await;
    }
}

#[tokio::test]
#[ignore = "Requires live PostgreSQL; run with `cargo test --workspace --test api_e2e -- --ignored --test-threads=1`"]
async fn migrations_are_idempotent_and_health_is_ok() {
    let cfg = e2e_config();
    let pool = connect_e2e_pool(&cfg).await;

    // Running migrations twice must succeed cleanly without errors.
    db::run_migrations(&pool)
        .await
        .expect("first run_migrations");
    db::run_migrations(&pool)
        .await
        .expect("second (idempotent) run_migrations");

    let app = build_live_router(pool, cfg);
    let resp = send_json(&app, Method::GET, "/api/v1/system/health", None, None).await;
    assert_eq!(resp.status(), StatusCode::OK);

    let json = common::response_json(resp).await;
    assert_eq!(json["success"], true);
    assert_eq!(json["data"]["status"], "operational");
    assert_eq!(json["data"]["database"], true);
    assert_eq!(json["data"]["runtime"], "rust");
}

#[tokio::test]
#[ignore = "Requires live PostgreSQL; run with `cargo test --workspace --test api_e2e -- --ignored --test-threads=1`"]
async fn full_oss_api_lifecycle_and_security_isolation() {
    let cfg = e2e_config();
    let pool = connect_e2e_pool(&cfg).await;

    db::run_migrations(&pool)
        .await
        .expect("run_migrations before e2e");
    ensure_seed_templates(&pool).await;
    cleanup_all_organizations(&pool).await;

    let app = build_live_router(pool.clone(), cfg);

    // 1. Setup status reports uninitialized workspace before first registration.
    let setup_resp = send_json(&app, Method::GET, "/api/v1/auth/setup-status", None, None).await;
    assert_eq!(setup_resp.status(), StatusCode::OK);
    let setup_json = common::response_json(setup_resp).await;
    assert_eq!(setup_json["success"], true);
    assert_eq!(setup_json["data"]["initialized"], false);
    assert_eq!(setup_json["data"]["registrationOpen"], true);

    // 2. Register the single self-hosted workspace and admin user.
    let email = "e2e-founder@soocify.local";
    let password = "E2eStrongPassword123!";
    let reg_resp = send_json(
        &app,
        Method::POST,
        "/api/v1/auth/register",
        None,
        Some(json!({
            "email": email,
            "password": password,
            "firstName": "E2E",
            "lastName": "Founder",
            "organizationName": "E2E Workspace",
            "organizationSlug": "e2e-workspace",
            "accountType": "company",
            "timezone": "UTC",
        })),
    )
    .await;
    assert_eq!(reg_resp.status(), StatusCode::CREATED);
    let reg_json = common::response_json(reg_resp).await;
    assert_eq!(reg_json["success"], true);
    let reg_access = reg_json["data"]["accessToken"]
        .as_str()
        .expect("accessToken")
        .to_string();
    let reg_refresh = reg_json["data"]["refreshToken"]
        .as_str()
        .expect("refreshToken")
        .to_string();
    assert!(!reg_access.is_empty());
    assert!(!reg_refresh.is_empty());
    assert_eq!(reg_json["data"]["user"]["email"], email);
    assert_eq!(reg_json["data"]["user"]["role"], "admin");
    assert_eq!(reg_json["data"]["organization"]["slug"], "e2e-workspace");

    let org_id = Uuid::parse_str(
        reg_json["data"]["organization"]["id"]
            .as_str()
            .expect("organization.id"),
    )
    .expect("valid org uuid");

    // 3. Second registration must be rejected with 403 FORBIDDEN (single workspace lock).
    let second_reg = send_json(
        &app,
        Method::POST,
        "/api/v1/auth/register",
        None,
        Some(json!({
            "email": "second-user@soocify.local",
            "password": "AnotherPassword123!",
            "firstName": "Second",
            "organizationName": "Second Workspace",
            "accountType": "company",
        })),
    )
    .await;
    assert_eq!(second_reg.status(), StatusCode::FORBIDDEN);
    let second_reg_json = common::response_json(second_reg).await;
    assert_eq!(second_reg_json["success"], false);
    assert_eq!(second_reg_json["statusCode"], 403);

    // 4. Login with wrong password -> 401 UNAUTHORIZED.
    let bad_login = send_json(
        &app,
        Method::POST,
        "/api/v1/auth/login",
        None,
        Some(json!({
            "email": email,
            "password": "WrongPassword999!",
        })),
    )
    .await;
    assert_eq!(bad_login.status(), StatusCode::UNAUTHORIZED);

    // 5. Login with valid credentials -> 200 OK.
    let login_resp = send_json(
        &app,
        Method::POST,
        "/api/v1/auth/login",
        None,
        Some(json!({
            "email": email,
            "password": password,
        })),
    )
    .await;
    assert_eq!(login_resp.status(), StatusCode::OK);
    let login_json = common::response_json(login_resp).await;
    let login_access = login_json["data"]["accessToken"]
        .as_str()
        .expect("login accessToken")
        .to_string();
    let login_refresh = login_json["data"]["refreshToken"]
        .as_str()
        .expect("login refreshToken")
        .to_string();

    // 6. GET /api/v1/auth/me and GET /api/v1/me/bootstrap -> 200 OK.
    let me_resp = send_json(
        &app,
        Method::GET,
        "/api/v1/auth/me",
        Some(&login_access),
        None,
    )
    .await;
    assert_eq!(me_resp.status(), StatusCode::OK);
    let me_json = common::response_json(me_resp).await;
    assert_eq!(me_json["data"]["email"], email);
    assert_eq!(me_json["data"]["organizationId"], org_id.to_string());

    let boot_resp = send_json(
        &app,
        Method::GET,
        "/api/v1/me/bootstrap",
        Some(&login_access),
        None,
    )
    .await;
    assert_eq!(boot_resp.status(), StatusCode::OK);
    let boot_json = common::response_json(boot_resp).await;
    assert_eq!(boot_json["data"]["user"]["email"], email);
    assert_eq!(boot_json["data"]["organization"]["id"], org_id.to_string());

    // 7. POST /api/v1/auth/refresh -> 200 OK with rotated accessToken.
    let refresh_resp = send_json(
        &app,
        Method::POST,
        "/api/v1/auth/refresh",
        None,
        Some(json!({ "refreshToken": login_refresh })),
    )
    .await;
    assert_eq!(refresh_resp.status(), StatusCode::OK);
    let refresh_json = common::response_json(refresh_resp).await;
    let access_token = refresh_json["data"]["accessToken"]
        .as_str()
        .expect("refreshed accessToken")
        .to_string();
    assert!(!access_token.is_empty());

    // 8. Posts CRUD lifecycle (create draft -> get -> patch -> list -> delete).
    let create_post_resp = send_json(
        &app,
        Method::POST,
        "/api/v1/posts",
        Some(&access_token),
        Some(json!({
            "title": "E2E Launch Draft",
            "content": "Launching our self-hosted workspace!",
            "contentType": "text",
        })),
    )
    .await;
    assert_eq!(create_post_resp.status(), StatusCode::CREATED);
    let create_post_json = common::response_json(create_post_resp).await;
    let post_id = create_post_json["data"]["id"]
        .as_str()
        .expect("created post id")
        .to_string();
    assert_eq!(create_post_json["data"]["status"], "draft");

    let get_post_resp = send_json(
        &app,
        Method::GET,
        &format!("/api/v1/posts/{post_id}"),
        Some(&access_token),
        None,
    )
    .await;
    assert_eq!(get_post_resp.status(), StatusCode::OK);
    let get_post_json = common::response_json(get_post_resp).await;
    assert_eq!(get_post_json["data"]["id"], post_id);

    let patch_post_resp = send_json(
        &app,
        Method::PATCH,
        &format!("/api/v1/posts/{post_id}"),
        Some(&access_token),
        Some(json!({
            "title": "E2E Launch Draft (Edited)",
            "content": "Updated content for E2E verification",
        })),
    )
    .await;
    assert_eq!(patch_post_resp.status(), StatusCode::OK);
    let patch_post_json = common::response_json(patch_post_resp).await;
    assert_eq!(
        patch_post_json["data"]["title"],
        "E2E Launch Draft (Edited)"
    );

    let list_posts_resp = send_json(
        &app,
        Method::GET,
        "/api/v1/posts",
        Some(&access_token),
        None,
    )
    .await;
    assert_eq!(list_posts_resp.status(), StatusCode::OK);
    let list_posts_json = common::response_json(list_posts_resp).await;
    let posts_arr = list_posts_json["data"]["posts"]
        .as_array()
        .expect("data.posts array");
    assert!(
        posts_arr
            .iter()
            .any(|p| p["id"].as_str() == Some(post_id.as_str())),
        "created draft must appear in GET /api/v1/posts"
    );

    let delete_post_resp = send_json(
        &app,
        Method::DELETE,
        &format!("/api/v1/posts/{post_id}"),
        Some(&access_token),
        None,
    )
    .await;
    assert_eq!(delete_post_resp.status(), StatusCode::OK);

    // 9. Content categories create & list.
    let create_cat_resp = send_json(
        &app,
        Method::POST,
        "/api/v1/content-categories",
        Some(&access_token),
        Some(json!({
            "name": "Product Updates",
            "description": "Weekly changelog notes",
            "color": "#2563eb",
            "slots": [
                { "dayOfWeek": 1, "timeOfDay": "09:00" }
            ]
        })),
    )
    .await;
    assert_eq!(create_cat_resp.status(), StatusCode::CREATED);
    let create_cat_json = common::response_json(create_cat_resp).await;
    let cat_id = create_cat_json["data"]["id"]
        .as_str()
        .expect("category id")
        .to_string();

    let list_cat_resp = send_json(
        &app,
        Method::GET,
        "/api/v1/content-categories",
        Some(&access_token),
        None,
    )
    .await;
    assert_eq!(list_cat_resp.status(), StatusCode::OK);
    let list_cat_json = common::response_json(list_cat_resp).await;
    assert!(list_cat_json["data"]
        .as_array()
        .expect("categories array")
        .iter()
        .any(|c| c["id"].as_str() == Some(cat_id.as_str())));

    // 10. Short links create + public /s/{code} redirect.
    let create_link_resp = send_json(
        &app,
        Method::POST,
        "/api/v1/links",
        Some(&access_token),
        Some(json!({
            "targetUrl": "https://soocify.com/docs",
            "label": "Docs Link",
        })),
    )
    .await;
    assert_eq!(create_link_resp.status(), StatusCode::CREATED);
    let create_link_json = common::response_json(create_link_resp).await;
    let code = create_link_json["data"]["code"]
        .as_str()
        .expect("short link code")
        .to_string();
    assert!(!code.is_empty());

    let redirect_resp = send_json(&app, Method::GET, &format!("/s/{code}"), None, None).await;
    assert!(
        matches!(
            redirect_resp.status(),
            StatusCode::FOUND | StatusCode::TEMPORARY_REDIRECT
        ),
        "expected 302/307 redirect for /s/{code}, got {}",
        redirect_resp.status()
    );
    assert_eq!(
        redirect_resp
            .headers()
            .get(header::LOCATION)
            .and_then(|v| v.to_str().ok()),
        Some("https://soocify.com/docs")
    );

    // 11. Developer API key + Public API scope enforcement + revocation.
    let create_key_resp = send_json(
        &app,
        Method::POST,
        "/api/v1/developer/keys",
        Some(&access_token),
        Some(json!({
            "name": "E2E Posts Key",
            "scopes": ["posts:read", "posts:write"],
        })),
    )
    .await;
    assert_eq!(create_key_resp.status(), StatusCode::CREATED);
    let create_key_json = common::response_json(create_key_resp).await;
    let key_id = create_key_json["data"]["id"]
        .as_str()
        .expect("api key id")
        .to_string();
    let scoped_api_key = create_key_json["data"]["key"]
        .as_str()
        .expect("plaintext api key")
        .to_string();
    assert!(scoped_api_key.starts_with("sk_"));

    let ping_resp = send_json(
        &app,
        Method::GET,
        "/api/v1/v1/ping",
        Some(&scoped_api_key),
        None,
    )
    .await;
    assert_eq!(ping_resp.status(), StatusCode::OK);
    let ping_json = common::response_json(ping_resp).await;
    assert_eq!(ping_json["data"]["ok"], true);
    assert_eq!(ping_json["data"]["organizationId"], org_id.to_string());

    let pub_post_resp = send_json(
        &app,
        Method::POST,
        "/api/v1/v1/posts",
        Some(&scoped_api_key),
        Some(json!({
            "title": "Public API Draft",
            "content": "Created through /api/v1/v1/posts",
        })),
    )
    .await;
    assert_eq!(pub_post_resp.status(), StatusCode::CREATED);

    // Missing `analytics:read` scope must return 403 FORBIDDEN.
    let analytics_denied = send_json(
        &app,
        Method::GET,
        "/api/v1/v1/analytics",
        Some(&scoped_api_key),
        None,
    )
    .await;
    assert_eq!(analytics_denied.status(), StatusCode::FORBIDDEN);

    // Revoke key and verify immediate 401 UNAUTHORIZED.
    let revoke_resp = send_json(
        &app,
        Method::DELETE,
        &format!("/api/v1/developer/keys/{key_id}"),
        Some(&access_token),
        None,
    )
    .await;
    assert_eq!(revoke_resp.status(), StatusCode::OK);

    let revoked_ping = send_json(
        &app,
        Method::GET,
        "/api/v1/v1/ping",
        Some(&scoped_api_key),
        None,
    )
    .await;
    assert_eq!(revoked_ping.status(), StatusCode::UNAUTHORIZED);

    // 12. MCP JSON-RPC initialize & tools/list with wildcard API key.
    let mcp_key_resp = send_json(
        &app,
        Method::POST,
        "/api/v1/developer/keys",
        Some(&access_token),
        Some(json!({
            "name": "E2E MCP Key",
            "scopes": ["*"],
        })),
    )
    .await;
    assert_eq!(mcp_key_resp.status(), StatusCode::CREATED);
    let mcp_key_json = common::response_json(mcp_key_resp).await;
    let mcp_api_key = mcp_key_json["data"]["key"]
        .as_str()
        .expect("mcp api key")
        .to_string();

    let mcp_init = send_json(
        &app,
        Method::POST,
        "/api/v1/mcp",
        Some(&mcp_api_key),
        Some(json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {},
        })),
    )
    .await;
    assert_eq!(mcp_init.status(), StatusCode::OK);
    let mcp_init_json = common::response_json(mcp_init).await;
    assert_eq!(mcp_init_json["jsonrpc"], "2.0");
    assert_eq!(mcp_init_json["result"]["serverInfo"]["name"], "soocify");

    let mcp_tools = send_json(
        &app,
        Method::POST,
        "/api/v1/mcp",
        Some(&mcp_api_key),
        Some(json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/list",
            "params": {},
        })),
    )
    .await;
    assert_eq!(mcp_tools.status(), StatusCode::OK);
    let mcp_tools_json = common::response_json(mcp_tools).await;
    let tools = mcp_tools_json["result"]["tools"]
        .as_array()
        .expect("MCP tools array");
    assert!(!tools.is_empty(), "MCP tools/list must return tools");

    // 13. Logout revokes the active session.
    let logout_resp = send_json(
        &app,
        Method::POST,
        "/api/v1/auth/logout",
        Some(&access_token),
        None,
    )
    .await;
    assert_eq!(logout_resp.status(), StatusCode::OK);

    let after_logout = send_json(
        &app,
        Method::GET,
        "/api/v1/auth/me",
        Some(&access_token),
        None,
    )
    .await;
    assert_eq!(after_logout.status(), StatusCode::UNAUTHORIZED);

    // 14. Clean up test workspace so repeated runs stay idempotent.
    cleanup_organization(&pool, org_id).await;
}
