mod common;

use soocify_core::modules::notifications::{
    NotificationPreferences, UpdateNotificationPreferencesDto,
};

#[test]
fn notification_preferences_include_ai_assistant_reply_keys() {
    let mut prefs = NotificationPreferences::default();
    assert!(prefs.ai_assistant_replies);
    assert!(prefs.push_ai_assistant_reply);

    let json = serde_json::to_value(&prefs).unwrap();
    assert_eq!(json["aiAssistantReplies"], true);
    assert_eq!(json["pushAiAssistantReply"], true);

    let patch: UpdateNotificationPreferencesDto = serde_json::from_value(serde_json::json!({
        "aiAssistantReplies": false,
        "pushAiAssistantReply": false,
        "customExtensionFlag": true
    }))
    .unwrap();
    prefs.apply_patch(patch);
    assert!(!prefs.ai_assistant_replies);
    assert!(!prefs.push_ai_assistant_reply);
    assert!(prefs.email_notifications);

    let updated = serde_json::to_value(&prefs).unwrap();
    assert_eq!(updated["customExtensionFlag"], true);
}
