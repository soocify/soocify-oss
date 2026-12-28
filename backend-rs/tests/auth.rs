mod common;

use soocify_core::{
    auth::{decode_access_token, decode_refresh_token, mint_tokens},
    modules::auth::validate_oss_account_type,
};
use uuid::Uuid;

#[test]
fn mints_and_verifies_access_and_refresh_tokens() {
    let cfg = common::test_config();
    let uid = Uuid::new_v4();
    let oid = Uuid::new_v4();

    let (access, refresh) = mint_tokens(&cfg, uid, "founder@soocify.com", oid, "admin").unwrap();
    assert_ne!(access, refresh);

    let access_claims = decode_access_token(&cfg, &access).unwrap();
    assert_eq!(access_claims.sub, uid);
    assert_eq!(access_claims.organization_id, oid);
    assert_eq!(access_claims.role, "admin");
    assert_eq!(access_claims.email, "founder@soocify.com");

    // Access token must not verify as refresh token and vice-versa.
    assert!(decode_refresh_token(&cfg, &access).is_err());
    assert!(decode_access_token(&cfg, &refresh).is_err());

    let refresh_claims = decode_refresh_token(&cfg, &refresh).unwrap();
    assert_eq!(refresh_claims.sub, uid);
    assert_eq!(refresh_claims.organization_id, oid);
}

#[test]
fn restricts_oss_account_types_to_company_or_agency() {
    assert_eq!(validate_oss_account_type(None).unwrap(), "company");
    assert_eq!(
        validate_oss_account_type(Some("company")).unwrap(),
        "company"
    );
    assert_eq!(validate_oss_account_type(Some("Agency")).unwrap(), "agency");
    assert!(validate_oss_account_type(Some("creator")).is_err());
    assert!(validate_oss_account_type(Some("platform")).is_err());
    assert!(validate_oss_account_type(Some("client")).is_err());
}
