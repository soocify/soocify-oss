pub mod dto;
pub mod handlers;
pub mod model;
pub mod repo;
pub mod service;

pub use dto::*;
pub use handlers::*;
pub use model::*;
pub use service::{get_effective_permissions, get_sidebar_for_user, slugify};

use axum::{
    routing::{get, post},
    Router,
};

use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        // Permissions endpoints
        .route(
            "/permissions/my-permissions",
            get(handlers::get_my_permissions),
        )
        .route("/permissions/sidebar", get(handlers::get_sidebar))
        .route(
            "/permissions/sidebar-items",
            get(handlers::get_all_sidebar_items),
        )
        .route("/permissions/all", get(handlers::get_all_permissions))
        .route("/permissions/check", post(handlers::check_permission))
        .route("/permissions/roles", get(handlers::get_enum_roles))
        .route(
            "/permissions/users/{user_id}/access",
            get(handlers::get_user_access)
                .put(handlers::set_user_access)
                .delete(handlers::reset_user_access),
        )
        // Organization Roles endpoints
        .route(
            "/roles",
            get(handlers::list_roles).post(handlers::create_role),
        )
        .route("/roles/catalogue", get(handlers::role_catalogue))
        .route(
            "/roles/{id}",
            get(handlers::get_role)
                .put(handlers::update_role)
                .delete(handlers::delete_role),
        )
        .route("/roles/{id}/assign/{user_id}", post(handlers::assign_role))
}
