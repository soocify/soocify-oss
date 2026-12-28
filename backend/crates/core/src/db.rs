use std::{str::FromStr, time::Duration};

use anyhow::Context;
use sqlx::{
    postgres::{PgConnectOptions, PgPoolOptions, PgSslMode},
    PgPool,
};

use crate::config::DbConfig;

pub async fn connect_pool(cfg: &DbConfig, max_connections: u32) -> anyhow::Result<PgPool> {
    let options = match &cfg.url {
        Some(url) => {
            PgConnectOptions::from_str(url).with_context(|| "Invalid DATABASE_URL format")?
        }
        None => {
            let mut opts = PgConnectOptions::new()
                .host(&cfg.host)
                .port(cfg.port)
                .username(&cfg.username)
                .password(&cfg.password)
                .database(&cfg.database);
            opts = opts.ssl_mode(if cfg.ssl {
                PgSslMode::Require
            } else {
                PgSslMode::Prefer
            });
            opts
        }
    };

    let target = cfg.display_target();
    let pool = PgPoolOptions::new()
        .max_connections(max_connections)
        .min_connections(0)
        .acquire_timeout(Duration::from_secs(10))
        .idle_timeout(Duration::from_secs(300))
        .connect_with(options)
        .await
        .with_context(|| {
            format!(
                "Could not connect to PostgreSQL at {target}. Verify Postgres is running, credentials match .env, and database \"{}\" exists.",
                cfg.database
            )
        })?;
    Ok(pool)
}

pub async fn run_migrations(pool: &PgPool) -> anyhow::Result<()> {
    let mut migrator = sqlx::migrate!("../../migrations");
    migrator.set_ignore_missing(true);
    migrator.run(pool).await?;
    Ok(())
}
