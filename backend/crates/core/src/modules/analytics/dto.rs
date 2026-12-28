use serde::{Deserialize, Serialize};
use serde_json::Value;
use utoipa::ToSchema;
use uuid::Uuid;

#[derive(Debug, Default, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct AnalyticsMetrics {
    pub impressions: i64,
    pub reach: i64,
    pub engagement: i64,
    pub likes: i64,
    pub comments: i64,
    pub shares: i64,
    pub saves: i64,
    pub clicks: i64,
    pub video_views: i64,
}

impl AnalyticsMetrics {
    pub fn add_json(&mut self, v: &Value) {
        self.impressions += json_i64(v, "impressions");
        self.reach += json_i64(v, "reach");
        self.engagement += json_i64(v, "engagement");
        self.likes += json_i64(v, "likes");
        self.comments += json_i64(v, "comments");
        self.shares += json_i64(v, "shares");
        self.saves += json_i64(v, "saves");
        self.clicks += json_i64(v, "clicks");
        self.video_views += json_i64(v, "videoViews").max(json_i64(v, "views"));
    }

    pub fn add(&mut self, other: &Self) {
        self.impressions += other.impressions;
        self.reach += other.reach;
        self.engagement += other.engagement;
        self.likes += other.likes;
        self.comments += other.comments;
        self.shares += other.shares;
        self.saves += other.saves;
        self.clicks += other.clicks;
        self.video_views += other.video_views;
    }

    pub fn engagement_rate(&self) -> f64 {
        let denom = if self.impressions > 0 {
            self.impressions
        } else if self.reach > 0 {
            self.reach
        } else {
            return 0.0;
        };
        ((self.engagement as f64 / denom as f64) * 1000.0).round() / 10.0
    }
}

#[derive(Debug, Default, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct AnalyticsTimeseriesPoint {
    pub date: String,
    pub followers: i64,
    pub following: i64,
    pub posts_count: i64,
    pub impressions: i64,
    pub reach: i64,
    pub engagement: i64,
    pub likes: i64,
    pub comments: i64,
    pub shares: i64,
    pub views: i64,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ContentInsightView {
    #[serde(rename = "type")]
    pub insight_type: String,
    pub title: String,
    pub description: String,
    pub data: Value,
    pub recommendations: Vec<String>,
    pub confidence: f64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DashboardQuery {
    pub client_id: Option<Uuid>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalyticsRangeQuery {
    pub start_date: Option<String>,
    pub end_date: Option<String>,
    pub platform: Option<String>,
    pub client_id: Option<Uuid>,
    pub social_account_id: Option<Uuid>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InsightsQuery {
    pub days: Option<i64>,
}

pub(super) fn json_i64(v: &Value, key: &str) -> i64 {
    match v.get(key) {
        Some(Value::Number(n)) => n
            .as_i64()
            .or_else(|| n.as_f64().map(|f| f.round() as i64))
            .unwrap_or(0),
        Some(Value::String(s)) => s.parse::<i64>().unwrap_or(0),
        _ => 0,
    }
}
