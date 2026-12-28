use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde::Serialize;
use serde_json::Value;
use utoipa::ToSchema;

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ErrorEnvelope {
    pub success: bool,
    pub data: Option<Value>,
    pub message: String,
    pub status_code: u16,
}

#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("{0}")]
    BadRequest(String),

    #[error("Validation failed")]
    Validation(Vec<String>),

    #[error("{0}")]
    Unauthorized(String),

    #[error("{0}")]
    Forbidden(String),

    #[error("{0}")]
    NotFound(String),

    #[error("{0}")]
    Conflict(String),

    #[error("Database error: {0}")]
    Database(#[from] sqlx::Error),

    #[error("Internal error: {0}")]
    Internal(#[from] anyhow::Error),
}

impl AppError {
    pub fn bad_request(msg: impl Into<String>) -> Self {
        Self::BadRequest(msg.into())
    }

    pub fn unauthorized(msg: impl Into<String>) -> Self {
        Self::Unauthorized(msg.into())
    }

    pub fn forbidden(msg: impl Into<String>) -> Self {
        Self::Forbidden(msg.into())
    }

    pub fn not_found(msg: impl Into<String>) -> Self {
        Self::NotFound(msg.into())
    }

    pub fn conflict(msg: impl Into<String>) -> Self {
        Self::Conflict(msg.into())
    }
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        let is_prod = std::env::var("NODE_ENV")
            .map(|v| v.eq_ignore_ascii_case("production"))
            .unwrap_or(false);

        let (status, message, data) = match self {
            AppError::BadRequest(msg) => (StatusCode::BAD_REQUEST, msg, None),
            AppError::Validation(errs) => (
                StatusCode::BAD_REQUEST,
                "Validation failed".to_string(),
                Some(Value::Array(errs.into_iter().map(Value::String).collect())),
            ),
            AppError::Unauthorized(msg) => (StatusCode::UNAUTHORIZED, msg, None),
            AppError::Forbidden(msg) => (StatusCode::FORBIDDEN, msg, None),
            AppError::NotFound(msg) => (StatusCode::NOT_FOUND, msg, None),
            AppError::Conflict(msg) => (StatusCode::CONFLICT, msg, None),
            AppError::Database(err) => {
                // Map PostgreSQL unique constraint violation (23505) to 409 Conflict
                if let sqlx::Error::Database(db_err) = &err {
                    if db_err.code().as_deref() == Some("23505") {
                        return (
                            StatusCode::CONFLICT,
                            Json(ErrorEnvelope {
                                success: false,
                                data: None,
                                message: "A record with those details already exists.".into(),
                                status_code: StatusCode::CONFLICT.as_u16(),
                            }),
                        )
                            .into_response();
                    }
                }
                tracing::error!(error = %err, "Database error");
                let msg = if is_prod {
                    "Internal server error".to_string()
                } else {
                    err.to_string()
                };
                (StatusCode::INTERNAL_SERVER_ERROR, msg, None)
            }
            AppError::Internal(err) => {
                tracing::error!(error = %err, "Internal server error");
                let msg = if is_prod {
                    "Internal server error".to_string()
                } else {
                    err.to_string()
                };
                (StatusCode::INTERNAL_SERVER_ERROR, msg, None)
            }
        };

        (
            status,
            Json(ErrorEnvelope {
                success: false,
                data,
                message,
                status_code: status.as_u16(),
            }),
        )
            .into_response()
    }
}

pub type AppResult<T> = Result<T, AppError>;
