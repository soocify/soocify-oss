mod common;

use soocify_core::{config::parse_duration_secs, modules::permissions::slugify};

#[test]
fn slugifies_workspace_and_role_names() {
    assert_eq!(slugify("Northwind Coffee Co.!"), "northwind-coffee-co");
    assert_eq!(slugify("  My_Org  2026 "), "my-org-2026");
}

#[test]
fn parses_jwt_and_config_durations() {
    assert_eq!(parse_duration_secs("30d", 60), 30 * 86_400);
    assert_eq!(parse_duration_secs("15m", 60), 900);
    assert_eq!(parse_duration_secs("invalid", 120), 120);
}
