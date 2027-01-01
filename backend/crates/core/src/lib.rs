pub mod auth;
pub mod config;
pub mod crypto;
pub mod db;
pub mod error;
pub mod jobs;
pub mod mailer;
pub mod modules;
pub mod openapi;
pub mod realtime;
pub mod response;
pub mod scheduler;
pub mod state;
pub mod storage;

use axum::{
    extract::DefaultBodyLimit,
    http::{header, HeaderName, HeaderValue, Method},
    response::Html,
    routing::get,
    Json, Router,
};
use socketioxide::layer::SocketIoLayer;
use tower_http::{
    compression::CompressionLayer,
    cors::{AllowOrigin, CorsLayer},
    set_header::SetResponseHeaderLayer,
    trace::TraceLayer,
};
use utoipa::OpenApi;

use crate::{openapi::ApiDoc, state::AppState};

/// Extension hook point for optional add-on crates (such as a private `soocify-ee` crate).
///
/// Rule: `soocify-core` never depends on `soocify-ee`. Add-ons depend on `soocify-core`,
/// implement `CoreExtension`, and register themselves with `ExtensionRegistry` in `soocify-server`.
pub trait CoreExtension: Send + Sync {
    /// Human-readable extension identifier (logged at boot).
    fn name(&self) -> &'static str;

    /// Routes mounted under `/{api_prefix}` alongside core API routes.
    fn api_routes(&self) -> Router<AppState> {
        Router::new()
    }

    /// Optional public routes mounted at the root (outside `/{api_prefix}`).
    fn public_routes(&self) -> Router<AppState> {
        Router::new()
    }

    /// Optional OpenAPI hook to merge additional paths/schemas into `/api/docs/openapi.json`.
    fn extend_openapi(&self, _doc: &mut utoipa::openapi::OpenApi) {}
}

/// Ordered collection of external extensions wired into the router by `soocify-server`.
#[derive(Default)]
pub struct ExtensionRegistry {
    extensions: Vec<Box<dyn CoreExtension>>,
}

impl ExtensionRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn register<E: CoreExtension + 'static>(&mut self, ext: E) -> &mut Self {
        self.extensions.push(Box::new(ext));
        self
    }

    pub fn names(&self) -> Vec<&'static str> {
        self.extensions.iter().map(|e| e.name()).collect()
    }
}

pub fn build_router(state: AppState, socketio_layer: SocketIoLayer) -> Router {
    build_router_with_extensions(state, socketio_layer, ExtensionRegistry::new())
}

pub fn build_router_with_extensions(
    state: AppState,
    socketio_layer: SocketIoLayer,
    extensions: ExtensionRegistry,
) -> Router {
    let prefix = format!("/{}", state.config.api_prefix);

    let mut api_routes = Router::new()
        .merge(modules::system::router())
        .merge(modules::account_types::router())
        .merge(modules::auth::router())
        .merge(auth::cookies::csrf_router())
        .merge(modules::bootstrap::router())
        .merge(modules::permissions::router())
        .merge(modules::organizations::router())
        .merge(modules::users::router())
        .merge(modules::user_emails::router())
        .merge(modules::user_activity::router())
        .merge(modules::invitations::router())
        .merge(modules::clients::router())
        .merge(modules::social_accounts::router())
        .merge(modules::social_platforms::router())
        .merge(modules::social_sets::router())
        .merge(modules::posts::router())
        .merge(modules::content_categories::router())
        .merge(modules::content_sources::router())
        .merge(modules::links::router())
        .merge(modules::media::router())
        .merge(modules::inbox::router())
        .merge(modules::inbox_leads::router())
        .merge(modules::inbox_email::router())
        .merge(modules::inbox_webhooks::router())
        .merge(modules::analytics::router())
        .merge(modules::competitors::router())
        .merge(modules::notifications::router())
        .merge(modules::notifications_log::router())
        .merge(modules::email_log::router())
        .merge(modules::sync_logs::router())
        .merge(modules::ai::router())
        .merge(modules::ai_chat::router())
        .merge(modules::ads::router())
        .merge(modules::discord::router())
        .merge(modules::developer::router())
        .merge(modules::public_api::router())
        .merge(modules::mcp::router())
        .merge(modules::mcp_oauth::router());

    let mut public_routes = Router::new()
        .merge(modules::system::public_well_known_router())
        .merge(modules::links::public_redirect_router())
        .merge(modules::mcp_oauth::public_well_known_router());

    let mut openapi_doc = ApiDoc::openapi();
    for ext in &extensions.extensions {
        tracing::info!(extension = ext.name(), "Registering Soocify core extension");
        api_routes = api_routes.merge(ext.api_routes());
        public_routes = public_routes.merge(ext.public_routes());
        ext.extend_openapi(&mut openapi_doc);
    }

    let cors = build_cors(&state);

    let mut app = Router::new().merge(public_routes).nest(&prefix, api_routes);

    if !state.config.is_production() {
        let doc = std::sync::Arc::new(openapi_doc);
        app = app
            .route(
                "/api/docs/openapi.json",
                get({
                    let doc = std::sync::Arc::clone(&doc);
                    move || {
                        let doc = std::sync::Arc::clone(&doc);
                        async move { Json((*doc).clone()) }
                    }
                }),
            )
            .route("/api/docs", get(swagger_ui_html));
    }

    app.layer(socketio_layer)
        .layer(cors)
        .layer(CompressionLayer::new())
        .layer(DefaultBodyLimit::max(25 * 1024 * 1024))
        .layer(SetResponseHeaderLayer::overriding(
            HeaderName::from_static("x-soocify-api-version"),
            HeaderValue::from_static("1"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            HeaderName::from_static("x-content-type-options"),
            HeaderValue::from_static("nosniff"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            HeaderName::from_static("x-frame-options"),
            HeaderValue::from_static("DENY"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            HeaderName::from_static("referrer-policy"),
            HeaderValue::from_static("strict-origin-when-cross-origin"),
        ))
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}

async fn swagger_ui_html() -> Html<&'static str> {
    Html(
        r#"<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Soocify API Docs</title>
  <link rel="stylesheet" href="https://unpkg.com/swagger-ui-dist@5/swagger-ui.css" />
</head>
<body>
  <div id="swagger-ui"></div>
  <script src="https://unpkg.com/swagger-ui-dist@5/swagger-ui-bundle.js"></script>
  <script>
    window.onload = () => SwaggerUIBundle({ url: '/api/docs/openapi.json', dom_id: '#swagger-ui' });
  </script>
</body>
</html>"#,
    )
}

fn build_cors(state: &AppState) -> CorsLayer {
    let allowed = state.config.cors_origins.clone();
    let is_prod = state.config.is_production();

    CorsLayer::new()
        .allow_origin(AllowOrigin::predicate(move |origin, _parts| {
            let Ok(raw) = origin.to_str() else {
                return false;
            };
            let normalized = raw.trim_end_matches('/');
            if allowed.iter().any(|a| a == normalized) {
                return true;
            }
            if !is_prod
                && (normalized.starts_with("http://localhost")
                    || normalized.starts_with("http://127.0.0.1")
                    || normalized.starts_with("https://localhost"))
            {
                return true;
            }
            false
        }))
        .allow_credentials(true)
        .allow_methods([
            Method::GET,
            Method::POST,
            Method::PUT,
            Method::PATCH,
            Method::DELETE,
            Method::OPTIONS,
        ])
        .expose_headers([HeaderName::from_static("x-soocify-api-version")])
        .allow_headers([
            header::CONTENT_TYPE,
            header::AUTHORIZATION,
            header::COOKIE,
            HeaderName::from_static("x-api-key"),
            HeaderName::from_static("x-csrf-token"),
            HeaderName::from_static("x-auth-mode"),
            HeaderName::from_static("x-requested-with"),
            HeaderName::from_static("x-client-user-agent"),
            HeaderName::from_static("x-client-platform"),
            HeaderName::from_static("x-client-language"),
            HeaderName::from_static("x-client-timezone"),
        ])
}
