pub const AD_PLATFORMS: &[(&str, &str)] = &[
    ("meta", "Meta Ads (Facebook & Instagram)"),
    ("google", "Google Ads"),
    ("tiktok", "TikTok Ads"),
    ("linkedin", "LinkedIn Ads"),
    ("pinterest", "Pinterest Ads"),
    ("snapchat", "Snapchat Ads"),
];

#[derive(Debug, Default)]
pub struct PlatformAgg {
    pub accounts: i64,
    pub campaigns: i64,
    pub spend: f64,
    pub impressions: i64,
    pub clicks: i64,
}
