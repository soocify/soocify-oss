use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct DiscordStatusView {
    pub configured: bool,
    pub redirect_uri: String,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct DiscordInstallUrlQuery {
    pub client_id: Option<Uuid>,
    pub manage: Option<String>,
}

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct DiscordInstallUrlView {
    pub url: String,
}

#[derive(Debug, Deserialize)]
pub struct DiscordCallbackQuery {
    pub code: Option<String>,
    pub state: Option<String>,
    pub permissions: Option<String>,
    pub error: Option<String>,
    pub error_description: Option<String>,
}

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct DiscordServerView {
    pub id: Uuid,
    pub name: String,
    pub guild_id: String,
    pub icon: Option<String>,
    pub members: i32,
    pub default_channel_id: Option<String>,
    pub default_channel_name: Option<String>,
    pub moderation: bool,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct SetDefaultChannelDto {
    pub channel_id: String,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct SendDiscordMessageDto {
    pub channel_id: Option<String>,
    pub content: Option<String>,
    pub media_urls: Option<Vec<String>>,
    pub reply_to: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct RecentMessagesQuery {
    pub limit: Option<u32>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct EditDiscordMessageDto {
    pub content: String,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct CreateDiscordEventDto {
    pub name: String,
    pub start: String,
    pub end: Option<String>,
    pub description: Option<String>,
    pub location: Option<String>,
    pub channel_id: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct SearchMembersQuery {
    pub q: Option<String>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ModerationRequestDto {
    pub action: String,
    pub user_id: String,
    pub minutes: Option<i64>,
    pub role_id: Option<String>,
    pub reason: Option<String>,
    pub delete_message_hours: Option<i64>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ChannelInputDto {
    pub name: Option<String>,
    #[serde(rename = "type")]
    pub kind: Option<String>,
    pub category_id: Option<String>,
    pub topic: Option<String>,
    pub slowmode_seconds: Option<u32>,
    pub nsfw: Option<bool>,
    pub position: Option<i32>,
    pub private_to_role_ids: Option<Vec<String>>,
    pub read_only: Option<bool>,
    pub posting_role_ids: Option<Vec<String>>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ChannelAccessDto {
    pub role_id: Option<String>,
    pub allow: Option<Vec<String>>,
    pub deny: Option<Vec<String>>,
    pub reset: Option<bool>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct RoleInputDto {
    pub name: Option<String>,
    pub colour: Option<String>,
    pub show_separately: Option<bool>,
    pub mentionable: Option<bool>,
    pub permissions: Option<Vec<String>>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PostRulesDto {
    pub rules: Vec<String>,
    pub title: Option<String>,
    pub channel_id: Option<String>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct CreateAutoModDto {
    pub preset: String,
    pub name: Option<String>,
    pub keywords: Option<Vec<String>>,
    pub allow: Option<Vec<String>>,
    pub mention_limit: Option<u32>,
    pub alert_channel_id: Option<String>,
    pub timeout_minutes: Option<u32>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct UpdateServerDto {
    pub name: Option<String>,
    pub description: Option<String>,
    pub verification_level: Option<String>,
    pub welcome_channel_id: Option<String>,
    pub icon_url: Option<String>,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct CreateInviteDto {
    pub channel_id: Option<String>,
    pub max_age_hours: Option<u32>,
    pub max_uses: Option<u32>,
}
