//! The spend rules, as a pure function of the numbers (port of soocify-backend's
//! `ad-limits.ts`), so they can be tested without a platform or a database.

/// Who is acting: a person in the app, or an API key / AI assistant.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ActorKind {
    User,
    ApiKey,
}

impl ActorKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::User => "user",
            Self::ApiKey => "api_key",
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct LimitSettings {
    pub currency: Option<String>,
    pub daily_limit: Option<f64>,
    pub monthly_limit: Option<f64>,
    pub max_campaign_daily_budget: Option<f64>,
    pub ai_may_launch: bool,
}

impl LimitSettings {
    pub fn has_any_limit(&self) -> bool {
        self.daily_limit.is_some()
            || self.monthly_limit.is_some()
            || self.max_campaign_daily_budget.is_some()
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct SpendPicture {
    /// The ad account's currency.
    pub currency: String,
    /// What everything already running is set to spend per day, across the workspace.
    pub committed_daily: f64,
    /// What this action would add per day.
    pub additional_daily: f64,
    /// The daily budget the campaign itself would have afterwards.
    pub campaign_daily: f64,
    /// Spent so far this calendar month, across the workspace.
    pub month_to_date_spend: f64,
    /// Days left in the month, today included.
    pub days_left_in_month: i64,
}

const EPS: f64 = 1e-9;

fn fmt(amount: f64, currency: &str) -> String {
    format!("{amount:.2} {currency}")
}

/// May this action start, resume or raise spending? `Err` carries the reason.
pub fn check_spend(
    settings: &LimitSettings,
    actor: ActorKind,
    picture: &SpendPicture,
) -> Result<(), String> {
    let assistant = actor == ActorKind::ApiKey;

    if assistant && !settings.ai_may_launch {
        return Err("This workspace does not let AI assistants or API keys start spending. The campaign is saved paused; a person can launch it in Soocify.".into());
    }
    // An assistant never spends without a ceiling someone chose.
    if assistant && settings.daily_limit.is_none() {
        return Err("Set a daily ad spend limit in Soocify (Ads → Spend limits) before AI assistants can launch or raise budgets. The campaign is saved paused.".into());
    }
    if !settings.has_any_limit() {
        return Ok(());
    }

    if let Some(limit_currency) = settings.currency.as_deref() {
        if limit_currency != picture.currency {
            return Err(format!(
                "Spend limits are set in {limit_currency}, but this ad account spends in {0}. Set the limits in {0} or use an ad account in {limit_currency}.",
                picture.currency
            ));
        }
    }
    let currency = settings.currency.as_deref().unwrap_or(&picture.currency);

    if let Some(max) = settings.max_campaign_daily_budget {
        if picture.campaign_daily > max + EPS {
            return Err(format!(
                "This campaign would spend {} a day; the most any one campaign may spend is {}.",
                fmt(picture.campaign_daily, currency),
                fmt(max, currency)
            ));
        }
    }

    let new_daily = picture.committed_daily + picture.additional_daily;
    if let Some(limit) = settings.daily_limit {
        if new_daily > limit + EPS {
            return Err(format!(
                "That would take running campaigns to {} a day, over the daily limit of {} ({} already running).",
                fmt(new_daily, currency),
                fmt(limit, currency),
                fmt(picture.committed_daily, currency)
            ));
        }
    }

    if let Some(limit) = settings.monthly_limit {
        let projected =
            picture.month_to_date_spend + new_daily * picture.days_left_in_month.max(1) as f64;
        if projected > limit + EPS {
            return Err(format!(
                "At {} a day this month would reach about {} ({} spent so far), over the monthly limit of {}.",
                fmt(new_daily, currency),
                fmt(projected, currency),
                fmt(picture.month_to_date_spend, currency),
                fmt(limit, currency)
            ));
        }
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn picture() -> SpendPicture {
        SpendPicture {
            currency: "USD".into(),
            committed_daily: 30.0,
            additional_daily: 20.0,
            campaign_daily: 20.0,
            month_to_date_spend: 100.0,
            days_left_in_month: 10,
        }
    }

    fn limits() -> LimitSettings {
        LimitSettings {
            currency: Some("USD".into()),
            ai_may_launch: true,
            ..Default::default()
        }
    }

    #[test]
    fn no_limits_lets_people_spend() {
        assert!(check_spend(&limits(), ActorKind::User, &picture()).is_ok());
    }

    #[test]
    fn assistants_need_permission_and_a_daily_ceiling() {
        let mut s = limits();
        assert!(check_spend(&s, ActorKind::ApiKey, &picture())
            .unwrap_err()
            .contains("daily ad spend limit"));
        s.daily_limit = Some(100.0);
        assert!(check_spend(&s, ActorKind::ApiKey, &picture()).is_ok());
        s.ai_may_launch = false;
        assert!(check_spend(&s, ActorKind::ApiKey, &picture())
            .unwrap_err()
            .contains("does not let AI"));
    }

    #[test]
    fn enforces_each_limit() {
        let mut s = limits();
        s.max_campaign_daily_budget = Some(15.0);
        assert!(check_spend(&s, ActorKind::User, &picture())
            .unwrap_err()
            .contains("most any one campaign"));

        let mut s = limits();
        s.daily_limit = Some(49.0);
        assert!(check_spend(&s, ActorKind::User, &picture())
            .unwrap_err()
            .contains("over the daily limit"));
        s.daily_limit = Some(50.0);
        assert!(check_spend(&s, ActorKind::User, &picture()).is_ok());

        // 100 spent + 50/day × 10 days = 600.
        let mut s = limits();
        s.monthly_limit = Some(599.0);
        assert!(check_spend(&s, ActorKind::User, &picture())
            .unwrap_err()
            .contains("monthly limit"));
        s.monthly_limit = Some(600.0);
        assert!(check_spend(&s, ActorKind::User, &picture()).is_ok());
    }

    #[test]
    fn refuses_a_currency_the_limits_are_not_in() {
        let mut s = limits();
        s.daily_limit = Some(1000.0);
        let mut p = picture();
        p.currency = "EUR".into();
        assert!(check_spend(&s, ActorKind::User, &p)
            .unwrap_err()
            .contains("set in USD"));
    }
}
