use std::env;

#[derive(Debug, Clone)]
pub struct DbConfig {
    pub url: Option<String>,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub password: String,
    pub database: String,
    pub ssl: bool,
}

impl DbConfig {
    pub fn display_target(&self) -> String {
        if let Some(url) = &self.url {
            if let Some((_, rest)) = url.split_once('@') {
                return rest.to_string();
            }
            return url.clone();
        }
        format!("{}:{}/{}", self.host, self.port, self.database)
    }
}

#[derive(Debug, Clone)]
pub struct AppConfig {
    pub node_env: String,
    pub port: u16,
    pub api_prefix: String,
    pub api_url: String,
    pub frontend_url: String,
    pub cors_origins: Vec<String>,
    pub db: DbConfig,
    pub jwt_secret: String,
    pub jwt_expires_secs: i64,
    pub jwt_refresh_secret: String,
    pub jwt_refresh_expires_secs: i64,
    pub google_client_id: Option<String>,
}

impl AppConfig {
    pub fn from_env() -> anyhow::Result<Self> {
        let _ = dotenvy::dotenv();

        let node_env = env::var("NODE_ENV").unwrap_or_else(|_| "development".into());
        let port = env::var("PORT")
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(3001);
        let api_prefix = env::var("API_PREFIX")
            .unwrap_or_else(|_| "api/v1".into())
            .trim_matches('/')
            .to_string();
        let api_url = env::var("API_URL")
            .unwrap_or_else(|_| format!("http://localhost:{port}"))
            .trim_end_matches('/')
            .to_string();
        let frontend_url = env::var("FRONTEND_URL")
            .unwrap_or_else(|_| "http://localhost:3000".into())
            .trim_end_matches('/')
            .to_string();

        let cors_origins = env::var("CORS_ORIGINS")
            .unwrap_or_else(|_| frontend_url.clone())
            .split(',')
            .map(|s| s.trim().trim_end_matches('/').to_string())
            .filter(|s| !s.is_empty())
            .collect();

        let url = env::var("DATABASE_URL")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let db = DbConfig {
            url,
            host: env::var("DB_HOST").unwrap_or_else(|_| "localhost".into()),
            port: env::var("DB_PORT")
                .ok()
                .and_then(|v| v.parse().ok())
                .unwrap_or(5432),
            username: env::var("DB_USERNAME")
                .or_else(|_| env::var("DB_USER"))
                .unwrap_or_else(|_| "soocify".into()),
            password: env::var("DB_PASSWORD").unwrap_or_else(|_| "soocify".into()),
            database: env::var("DB_NAME")
                .or_else(|_| env::var("DB_DATABASE"))
                .unwrap_or_else(|_| "soocify".into()),
            ssl: env::var("DB_SSL")
                .map(|v| v.eq_ignore_ascii_case("true") || v == "1")
                .unwrap_or(false),
        };

        let jwt_secret = env::var("JWT_SECRET")
            .unwrap_or_else(|_| "dev-insecure-jwt-secret-change-in-production".into());
        let jwt_expires_secs = parse_duration_secs(
            &env::var("JWT_EXPIRES_IN").unwrap_or_else(|_| "7d".into()),
            7 * 86_400,
        );

        let jwt_refresh_secret =
            env::var("JWT_REFRESH_SECRET").unwrap_or_else(|_| format!("{jwt_secret}-refresh"));
        let jwt_refresh_expires_secs = parse_duration_secs(
            &env::var("JWT_REFRESH_EXPIRES_IN").unwrap_or_else(|_| "30d".into()),
            30 * 86_400,
        );

        let google_client_id = env::var("GOOGLE_SIGNIN_CLIENT_ID")
            .or_else(|_| env::var("GOOGLE_CLIENT_ID"))
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        Ok(Self {
            node_env,
            port,
            api_prefix,
            api_url,
            frontend_url,
            cors_origins,
            db,
            jwt_secret,
            jwt_expires_secs,
            jwt_refresh_secret,
            jwt_refresh_expires_secs,
            google_client_id,
        })
    }

    pub fn is_production(&self) -> bool {
        self.node_env.eq_ignore_ascii_case("production")
    }
}

/// Parses NestJS/ms-style duration strings (`7d`, `24h`, `30m`, `3600s`, `3600`) into seconds.
pub fn parse_duration_secs(raw: &str, default_secs: i64) -> i64 {
    let s = raw.trim().to_ascii_lowercase();
    if s.is_empty() {
        return default_secs;
    }
    if let Ok(n) = s.parse::<i64>() {
        return n.max(60);
    }
    let Some(unit_ch) = s.chars().next_back() else {
        return default_secs;
    };
    let num_part = &s[..s.len() - unit_ch.len_utf8()];
    let Ok(n) = num_part.parse::<i64>() else {
        return default_secs;
    };
    let mult = match unit_ch {
        's' => 1,
        'm' => 60,
        'h' => 3_600,
        'd' => 86_400,
        'w' => 7 * 86_400,
        _ => return default_secs,
    };
    (n * mult).max(60)
}

#[cfg(test)]
mod tests {
    use super::parse_duration_secs;

    #[test]
    fn parses_durations() {
        assert_eq!(parse_duration_secs("7d", 100), 7 * 86_400);
        assert_eq!(parse_duration_secs("24h", 100), 86_400);
        assert_eq!(parse_duration_secs("15m", 100), 900);
        assert_eq!(parse_duration_secs("3600", 100), 3600);
        assert_eq!(parse_duration_secs("bad", 1234), 1234);
    }
}
