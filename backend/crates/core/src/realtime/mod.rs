use serde_json::Value;
use socketioxide::{
    extract::{Data, SocketRef},
    layer::SocketIoLayer,
    SocketIo,
};
use sqlx::{postgres::PgListener, PgPool};

use crate::{auth::resolve_session_user, config::AppConfig};

/// Builds a Socket.IO v4 layer wire-compatible with `soocify-oss/frontend/src/services/socket.ts`.
pub fn build_socketio(db: PgPool, config: AppConfig) -> (SocketIoLayer, SocketIo) {
    let (layer, io) = SocketIo::new_layer();

    io.ns(
        "/",
        move |socket: SocketRef, Data(auth): Data<Option<Value>>| {
            let db = db.clone();
            let config = config.clone();
            async move {
                let token = auth
                    .as_ref()
                    .and_then(|v| v.get("token"))
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string())
                    .or_else(|| {
                        socket
                            .req_parts()
                            .headers
                            .get(axum::http::header::AUTHORIZATION)
                            .and_then(|h| h.to_str().ok())
                            .and_then(|s| s.strip_prefix("Bearer "))
                            .map(|s| s.to_string())
                    });

                let Some(token) = token else {
                    let _ = socket.disconnect();
                    return;
                };

                match resolve_session_user(&db, &config, &token).await {
                    Ok(user) => {
                        socket.join(format!("user:{}", user.id));
                        socket.join(format!("org:{}", user.organization_id));
                        socket.join(format!("role:{}:{}", user.organization_id, user.role));
                        if user.role == "super_admin" {
                            socket.join("platform");
                        }
                        tracing::debug!(
                            user_id = %user.id,
                            org_id = %user.organization_id,
                            role = %user.role,
                            "Realtime socket authenticated"
                        );
                    }
                    Err(err) => {
                        tracing::warn!(error = %err, "Rejected realtime socket connection");
                        let _ = socket.disconnect();
                    }
                }
            }
        },
    );

    (layer, io)
}

/// Bridges PostgreSQL `NOTIFY soocify_changes` events to Socket.IO rooms so writes from
/// any worker or SQL trigger appear live in every connected browser tab.
pub fn spawn_pg_notify_bridge(db: PgPool, io: SocketIo) {
    tokio::spawn(async move {
        loop {
            match PgListener::connect_with(&db).await {
                Ok(mut listener) => {
                    if let Err(err) = listener.listen("soocify_changes").await {
                        tracing::warn!(error = %err, "Failed to LISTEN on soocify_changes");
                        tokio::time::sleep(std::time::Duration::from_secs(5)).await;
                        continue;
                    }
                    tracing::info!("Listening for Postgres NOTIFY on channel `soocify_changes`");
                    while let Ok(notification) = listener.recv().await {
                        if let Ok(payload) = serde_json::from_str::<Value>(notification.payload()) {
                            if let Some(org_id) =
                                payload.get("organizationId").and_then(|v| v.as_str())
                            {
                                let room = format!("org:{org_id}");
                                let _ = io.to(room).emit("org:changed", &payload).await;
                            }
                        }
                    }
                }
                Err(err) => {
                    tracing::warn!(error = %err, "PgListener reconnect failed; retrying in 5s");
                    tokio::time::sleep(std::time::Duration::from_secs(5)).await;
                }
            }
        }
    });
}
