use std::{sync::Arc, time::Instant};

use dashmap::DashMap;
use serde::Serialize;
use socketioxide::SocketIo;
use sqlx::PgPool;
use uuid::Uuid;

use crate::config::AppConfig;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrgChangeStamps {
    pub version: i64,
    pub resources: std::collections::HashMap<String, i64>,
}

#[derive(Clone)]
pub struct AppState {
    pub db: PgPool,
    pub config: Arc<AppConfig>,
    pub io: SocketIo,
    pub started_at: Instant,
    /// Per-organization resource change timestamps (epoch ms) for `/auth/me` polling backstop.
    change_stamps: Arc<DashMap<Uuid, DashMap<String, i64>>>,
}

impl AppState {
    pub fn new(db: PgPool, config: AppConfig, io: SocketIo) -> Self {
        Self {
            db,
            config: Arc::new(config),
            io,
            started_at: Instant::now(),
            change_stamps: Arc::new(DashMap::new()),
        }
    }

    /// Broadcast an `org:changed` realtime event and record local change stamps.
    pub fn emit_org_changed(&self, org_id: Uuid, resources: &[&str]) {
        let now = chrono::Utc::now().timestamp_millis();
        let entry = self.change_stamps.entry(org_id).or_default();
        for res in resources {
            entry.insert((*res).to_string(), now);
        }

        let payload = serde_json::json!({
            "resources": resources,
            "at": now,
        });
        let room = format!("org:{org_id}");
        let io = self.io.clone();
        tokio::spawn(async move {
            let _ = io.to(room).emit("org:changed", &payload).await;
        });
    }

    pub fn change_stamps_for(&self, org_id: Uuid) -> OrgChangeStamps {
        let mut map = std::collections::HashMap::new();
        let mut max_ver = 0_i64;
        if let Some(entry) = self.change_stamps.get(&org_id) {
            for item in entry.iter() {
                let ts = *item.value();
                if ts > max_ver {
                    max_ver = ts;
                }
                map.insert(item.key().clone(), ts);
            }
        }
        OrgChangeStamps {
            version: max_ver,
            resources: map,
        }
    }

    /// Combined permissions version (user + org revisions) returned on `/auth/me` and `/permissions/sidebar`.
    pub async fn permissions_version(&self, user_id: Uuid, org_id: Uuid) -> i64 {
        let row: Option<(i32, i32)> = sqlx::query_as(
            r#"
            SELECT COALESCE(u.permissions_version, 0), COALESCE(o.permissions_version, 0)
              FROM users u
              JOIN organizations o ON o.id = $2
             WHERE u.id = $1
            "#,
        )
        .bind(user_id)
        .bind(org_id)
        .fetch_optional(&self.db)
        .await
        .ok()
        .flatten();

        match row {
            Some((u_rev, o_rev)) => (u_rev as i64) + (o_rev as i64),
            None => 0,
        }
    }
}
