use std::net::SocketAddr;

use soocify_core::{
    build_router_with_extensions,
    config::AppConfig,
    db,
    realtime::{build_socketio, spawn_pg_notify_bridge},
    state::AppState,
    ExtensionRegistry,
};
use tokio::net::TcpListener;
use tracing_subscriber::{layer::SubscriberExt, util::SubscriberInitExt, EnvFilter};

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::registry()
        .with(EnvFilter::try_from_default_env().unwrap_or_else(|_| {
            EnvFilter::new("soocify_server=debug,soocify_core=debug,tower_http=info,sqlx=warn")
        }))
        .with(tracing_subscriber::fmt::layer())
        .init();

    let config = AppConfig::from_env()?;
    let pool = db::connect_pool(&config.db, 20).await?;

    let (socketio_layer, io) = build_socketio(pool.clone(), config.clone());
    spawn_pg_notify_bridge(pool.clone(), io.clone());

    let port = config.port;
    let is_prod = config.is_production();
    let state = AppState::new(pool, config, io);
    let scheduler = soocify_core::scheduler::spawn_background_schedulers(state.clone());

    let extensions = ExtensionRegistry::new();
    // When building with `--features ee`, external EE extensions register here:
    // #[cfg(feature = "ee")]
    // extensions.register(soocify_ee::EeExtension::new());

    let app = build_router_with_extensions(state, socketio_layer, extensions);

    let addr = SocketAddr::from(([0, 0, 0, 0], port));
    let listener = TcpListener::bind(addr).await?;
    tracing::info!("Soocify Rust server listening on http://localhost:{port}");
    if !is_prod {
        tracing::info!("OpenAPI docs available at http://localhost:{port}/api/docs");
    }

    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await?;

    scheduler.shutdown();

    Ok(())
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };

    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut sig) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            sig.recv().await;
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
    tracing::info!("Shutdown signal received, draining connections…");
}
