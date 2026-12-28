mod seed;

use soocify_core::{config::AppConfig, db};
use tracing_subscriber::{layer::SubscriberExt, util::SubscriberInitExt, EnvFilter};

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::registry()
        .with(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| {
                EnvFilter::new("soocify_cli=debug,soocify_core=debug,sqlx=warn")
            }),
        )
        .with(tracing_subscriber::fmt::layer())
        .init();

    let args: Vec<String> = std::env::args().collect();
    let cmd = args.get(1).map(String::as_str);

    match cmd {
        Some("migrate") => {
            let config = AppConfig::from_env()?;
            let pool = db::connect_pool(&config.db, 2).await?;
            tracing::info!("Running SQLx database migrations…");
            db::run_migrations(&pool).await?;
            tracing::info!("Migrations completed successfully.");
        }
        Some("seed") => {
            let config = AppConfig::from_env()?;
            let pool = db::connect_pool(&config.db, 2).await?;
            let type_override = args
                .windows(2)
                .find(|w| w[0] == "--type")
                .map(|w| w[1].as_str());
            db::run_migrations(&pool).await?;
            seed::seed_defaults(&pool, type_override).await?;
        }
        _ => {
            eprintln!(
                "Soocify OSS CLI\n\n\
                 USAGE:\n  \
                   soocify-cli migrate\n  \
                   soocify-cli seed [--type company|agency]\n"
            );
            std::process::exit(1);
        }
    }

    Ok(())
}
