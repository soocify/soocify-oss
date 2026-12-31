//! The workspace's sign-ins to ad networks, and every action on them: connecting
//! (signed OAuth state), storing tokens encrypted, refreshing them, checking the
//! spend limits and logging who did what. Port of soocify-backend's
//! `AdNetworksService` plus the network half of `AdsService`.

use chrono::{Duration, Utc};
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use super::{
    days_left_in_month,
    limits::{check_spend, ActorKind, LimitSettings, SpendPicture},
    repo::{self, NewAction, SettingsRow, UpsertConnection},
    today_utc, AdAccountRow, AdCampaignInput, AdContext, DateRange, Network, NETWORKS,
};
use crate::{
    auth::AuthUser,
    crypto::{decrypt_token, encrypt_token},
    error::{AppError, AppResult},
    modules::social_platforms::{
        oauth::{sign_oauth_state, verify_oauth_state, OAuthStatePayload},
        types::platform_http_client,
    },
    state::AppState,
};

/// How long a sign-in link stays valid.
const STATE_TTL_SECS: i64 = 15 * 60;
/// Refresh a token this close to expiry.
const REFRESH_WINDOW_SECS: i64 = 5 * 60;
/// Keeps ad sign-ins apart from social-account sign-ins that share the signer.
const STATE_PLATFORM_PREFIX: &str = "ads:";

/// Who did it, for the ad action log.
#[derive(Debug, Clone)]
pub struct Actor {
    pub kind: ActorKind,
    pub id: Option<Uuid>,
    pub label: Option<String>,
}

impl Actor {
    pub fn from_user(user: &AuthUser) -> Self {
        let name = format!("{} {}", user.first_name, user.last_name)
            .trim()
            .to_string();
        Self {
            kind: ActorKind::User,
            id: Some(user.id),
            label: Some(if name.is_empty() {
                user.email.clone()
            } else {
                name
            }),
        }
    }
}

fn state_secret(state: &AppState) -> String {
    std::env::var("OAUTH_STATE_SECRET")
        .ok()
        .filter(|v| !v.trim().is_empty())
        .unwrap_or_else(|| state.config.jwt_secret.clone())
}

/// `<API_URL>/api/v1/ads/connect/<platform>/callback`, the URL to register with
/// the platform's developer app.
pub fn redirect_uri(state: &AppState, network: Network) -> String {
    let api_url = state.config.api_url.trim_end_matches('/');
    let prefix = state.config.api_prefix.trim_matches('/');
    if prefix.is_empty() {
        format!("{api_url}/ads/connect/{}/callback", network.key())
    } else {
        format!("{api_url}/{prefix}/ads/connect/{}/callback", network.key())
    }
}

fn http() -> AppResult<reqwest::Client> {
    platform_http_client()
}

// ---- connecting ---------------------------------------------------------------------

/// Every platform, whether this server is set up for it, and whether the workspace is connected.
pub async fn list_platforms(state: &AppState, organization_id: Uuid) -> AppResult<Vec<Value>> {
    let rows = repo::active_connections(&state.db, organization_id).await?;
    Ok(NETWORKS
        .iter()
        .map(|&network| {
            let connection = rows.iter().find(|r| r.platform == network.key());
            let configured = network.is_configured();
            json!({
                "platform": network.key(),
                "name": network.display_name(),
                "available": configured,
                "missingSetup": if configured { Vec::new() } else { network.required_env().to_vec() },
                "connected": connection.is_some(),
                "label": connection.and_then(|c| c.label.clone()),
                "connectedAt": connection.map(|c| c.created_at),
                "redirectUri": redirect_uri(state, network),
            })
        })
        .collect())
}

pub fn connect_url(state: &AppState, user: &AuthUser, platform: &str) -> AppResult<String> {
    let network = Network::parse(platform)?;
    if !network.is_configured() {
        return Err(AppError::bad_request(format!(
            "{} is not set up on this Soocify server yet. It needs: {}.",
            network.display_name(),
            network.required_env().join(", ")
        )));
    }
    let now = Utc::now().timestamp();
    let mut nonce = [0u8; 16];
    rand::fill(&mut nonce[..]);
    let payload = OAuthStatePayload {
        organization_id: user.organization_id,
        user_id: user.id,
        platform: format!("{STATE_PLATFORM_PREFIX}{}", network.key()),
        client_id: None,
        redirect_uri: redirect_uri(state, network),
        code_verifier: None,
        instance_url: None,
        nonce: hex::encode(nonce),
        iat: now,
        exp: now + STATE_TTL_SECS,
    };
    let signed = sign_oauth_state(&state_secret(state), &payload)?;
    Ok(network.authorize_url(&signed, &payload.redirect_uri))
}

#[derive(Debug, Default, Deserialize)]
pub struct CallbackQuery {
    pub code: Option<String>,
    pub auth_code: Option<String>,
    pub state: Option<String>,
    pub error: Option<String>,
    pub error_description: Option<String>,
}

/// The platform sent the person back. Returns where in Soocify to send them.
pub async fn handle_callback(state: &AppState, platform: &str, query: CallbackQuery) -> String {
    let base = state.config.frontend_url.trim_end_matches('/');
    let back = |params: &[(&str, &str)]| {
        let qs = params
            .iter()
            .map(|(k, v)| format!("{k}={}", urlencoding::encode(v)))
            .collect::<Vec<_>>()
            .join("&");
        format!("{base}/ads?{qs}")
    };
    match complete_connection(state, platform, query).await {
        Ok(key) => back(&[("connected", key)]),
        Err(err) => {
            tracing::warn!(platform, error = %err, "ad network connection failed");
            back(&[("adsError", &err.to_string()), ("platform", platform)])
        }
    }
}

async fn complete_connection(
    state: &AppState,
    platform: &str,
    query: CallbackQuery,
) -> AppResult<&'static str> {
    let network = Network::parse(platform)?;
    if let Some(err) = query.error {
        return Err(AppError::bad_request(
            query.error_description.unwrap_or(err),
        ));
    }
    let signed = query.state.ok_or_else(|| {
        AppError::bad_request("The sign-in link is broken. Start again from Soocify.")
    })?;
    let payload = verify_oauth_state(&state_secret(state), &signed, Utc::now().timestamp())?;
    if payload.platform != format!("{STATE_PLATFORM_PREFIX}{}", network.key()) {
        return Err(AppError::bad_request(
            "The sign-in came back for a different platform.",
        ));
    }
    let code = query
        .code
        .or(query.auth_code)
        .filter(|c| !c.is_empty())
        .ok_or_else(|| AppError::bad_request("The platform did not send a sign-in code."))?;

    let tokens = network
        .exchange_code(&http()?, &code, &payload.redirect_uri)
        .await?;
    let access = encrypt_token(&tokens.access_token);
    let refresh = tokens.refresh_token.as_deref().map(encrypt_token);
    repo::upsert_connection(
        &state.db,
        UpsertConnection {
            organization_id: payload.organization_id,
            platform: network.key(),
            access_token: &access,
            refresh_token: refresh.as_deref(),
            token_expires_at: tokens.expires_at,
            label: tokens.label.as_deref(),
            metadata: &Value::Object(tokens.metadata),
            connected_by_id: payload.user_id,
        },
    )
    .await?;
    state.emit_org_changed(payload.organization_id, &["ads"]);
    Ok(network.key())
}

pub async fn disconnect(state: &AppState, user: &AuthUser, platform: &str) -> AppResult<Value> {
    let network = Network::parse(platform)?;
    repo::delete_connection(&state.db, user.organization_id, network.key()).await?;
    log(
        state,
        user.organization_id,
        &Actor::from_user(user),
        LogEntry::new(network, "disconnect", "ok"),
    )
    .await;
    state.emit_org_changed(user.organization_id, &["ads"]);
    Ok(json!({ "platform": network.key(), "connected": false }))
}

/// A live token for this workspace's connection, refreshed when it is about to lapse.
pub(crate) async fn context(
    state: &AppState,
    organization_id: Uuid,
    network: Network,
) -> AppResult<AdContext> {
    let row = repo::active_connection(&state.db, organization_id, network.key())
        .await?
        .ok_or_else(|| {
            AppError::not_found(format!(
                "{} is not connected. Connect it on the Ads page in Soocify.",
                network.display_name()
            ))
        })?;
    let mut access_token = decrypt_token(&row.access_token);
    let lapsing = row
        .token_expires_at
        .is_some_and(|t| t - Utc::now() < Duration::seconds(REFRESH_WINDOW_SECS));
    if lapsing {
        let refresh_token = row
            .refresh_token
            .as_deref()
            .map(decrypt_token)
            .ok_or_else(|| {
                AppError::bad_request(format!(
                    "The {} sign-in has expired. Reconnect it on the Ads page.",
                    network.display_name()
                ))
            })?;
        if let Some(fresh) = network.refresh(&http()?, &refresh_token).await? {
            let enc_refresh = fresh.refresh_token.as_deref().map(encrypt_token);
            repo::update_tokens(
                &state.db,
                organization_id,
                row.id,
                &encrypt_token(&fresh.access_token),
                enc_refresh.as_deref(),
                fresh.expires_at,
            )
            .await?;
            access_token = fresh.access_token;
        }
    }
    Ok(AdContext {
        access_token,
        metadata: row.metadata,
    })
}

/// The ad account, if this workspace's connection can see it and it is active.
async fn own_account(
    state: &AppState,
    organization_id: Uuid,
    network: Network,
    account_id: &str,
) -> AppResult<(reqwest::Client, AdContext, AdAccountRow)> {
    let ctx = context(state, organization_id, network).await?;
    let http = http()?;
    let accounts = network.list_accounts(&http, &ctx).await?;
    let account = find_account(accounts, account_id).ok_or_else(|| {
        AppError::bad_request(format!(
            "{} account {account_id} is not one this workspace can use.",
            network.display_name()
        ))
    })?;
    if !account.active {
        return Err(AppError::bad_request(format!(
            "{} account {} is not active.",
            network.display_name(),
            account.name
        )));
    }
    Ok((http, ctx, account))
}

fn find_account(accounts: Vec<AdAccountRow>, account_id: &str) -> Option<AdAccountRow> {
    accounts
        .into_iter()
        .find(|a| a.id == account_id || a.id.split('@').next() == Some(account_id))
}

pub async fn accounts(
    state: &AppState,
    organization_id: Uuid,
    platform: &str,
) -> AppResult<Vec<AdAccountRow>> {
    let network = Network::parse(platform)?;
    let ctx = context(state, organization_id, network).await?;
    network.list_accounts(&http()?, &ctx).await
}

pub async fn campaigns(
    state: &AppState,
    organization_id: Uuid,
    platform: &str,
    account_id: &str,
    range: DateRange,
) -> AppResult<Value> {
    let network = Network::parse(platform)?;
    let (http, ctx, account) = own_account(state, organization_id, network, account_id).await?;
    let rows = network
        .list_campaigns(&http, &ctx, &account.id, range)
        .await?;
    Ok(json!(rows))
}

pub async fn locations(
    state: &AppState,
    organization_id: Uuid,
    platform: &str,
    account_id: &str,
    query: &str,
) -> AppResult<Value> {
    let query = query.trim();
    if query.is_empty() {
        return Err(AppError::bad_request("Search for something."));
    }
    let network = Network::parse(platform)?;
    let (http, ctx, account) = own_account(state, organization_id, network, account_id).await?;
    match network
        .search_locations(&http, &ctx, &account.id, query)
        .await?
    {
        Some(rows) => Ok(json!(rows)),
        None => Err(AppError::bad_request(format!(
            "{} targets by country code (e.g. US, NP); no search is needed.",
            network.display_name()
        ))),
    }
}

// ---- spend limits ----------------------------------------------------------------------

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateSettingsDto {
    #[serde(default, deserialize_with = "present")]
    pub currency: Option<Option<String>>,
    #[serde(default, deserialize_with = "present")]
    pub daily_limit: Option<Option<f64>>,
    #[serde(default, deserialize_with = "present")]
    pub monthly_limit: Option<Option<f64>>,
    #[serde(default, deserialize_with = "present")]
    pub max_campaign_daily_budget: Option<Option<f64>>,
    pub ai_may_launch: Option<bool>,
}

/// Distinguishes a field sent as `null` (clear it) from one left out (keep it).
fn present<'de, D, T>(d: D) -> Result<Option<Option<T>>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(d).map(Some)
}

fn settings_view(s: &SettingsRow, organization_id: Uuid) -> Value {
    json!({
        "organizationId": organization_id,
        "currency": s.currency,
        "dailyLimit": s.daily_limit,
        "monthlyLimit": s.monthly_limit,
        "maxCampaignDailyBudget": s.max_campaign_daily_budget,
        "aiMayLaunch": s.ai_may_launch,
    })
}

pub(crate) async fn load_settings(
    state: &AppState,
    organization_id: Uuid,
) -> AppResult<SettingsRow> {
    Ok(repo::settings(&state.db, organization_id)
        .await?
        .unwrap_or(SettingsRow {
            currency: None,
            daily_limit: None,
            monthly_limit: None,
            max_campaign_daily_budget: None,
            ai_may_launch: true,
        }))
}

pub async fn get_settings(state: &AppState, organization_id: Uuid) -> AppResult<Value> {
    Ok(settings_view(
        &load_settings(state, organization_id).await?,
        organization_id,
    ))
}

/// Applies an update to the stored settings, validating it as soocify-backend does.
pub fn apply_settings(mut s: SettingsRow, input: UpdateSettingsDto) -> AppResult<SettingsRow> {
    let amount = |v: Option<f64>| -> AppResult<Option<f64>> {
        match v {
            Some(n) if !n.is_finite() || n < 0.0 => Err(AppError::bad_request(
                "Limits must be positive numbers, or empty for none.",
            )),
            other => Ok(other),
        }
    };
    if let Some(v) = input.daily_limit {
        s.daily_limit = amount(v)?;
    }
    if let Some(v) = input.monthly_limit {
        s.monthly_limit = amount(v)?;
    }
    if let Some(v) = input.max_campaign_daily_budget {
        s.max_campaign_daily_budget = amount(v)?;
    }
    if let Some(v) = input.ai_may_launch {
        s.ai_may_launch = v;
    }
    if let Some(v) = input.currency {
        let currency = v
            .map(|c| c.trim().to_ascii_uppercase())
            .filter(|c| !c.is_empty());
        if let Some(c) = &currency {
            if c.len() != 3 || !c.chars().all(|ch| ch.is_ascii_uppercase()) {
                return Err(AppError::bad_request(
                    "Currency must be a 3-letter code, e.g. USD.",
                ));
            }
        }
        s.currency = currency;
    }
    let any = s.daily_limit.is_some()
        || s.monthly_limit.is_some()
        || s.max_campaign_daily_budget.is_some();
    if any && s.currency.is_none() {
        return Err(AppError::bad_request(
            "Choose the currency the limits are in.",
        ));
    }
    Ok(s)
}

pub async fn update_settings(
    state: &AppState,
    organization_id: Uuid,
    input: UpdateSettingsDto,
) -> AppResult<Value> {
    let s = apply_settings(load_settings(state, organization_id).await?, input)?;
    repo::save_settings(&state.db, organization_id, &s).await?;
    state.emit_org_changed(organization_id, &["ads"]);
    Ok(settings_view(&s, organization_id))
}

pub(crate) fn limit_settings(s: &SettingsRow) -> LimitSettings {
    LimitSettings {
        currency: s.currency.clone(),
        daily_limit: s.daily_limit,
        monthly_limit: s.monthly_limit,
        max_campaign_daily_budget: s.max_campaign_daily_budget,
        ai_may_launch: s.ai_may_launch,
    }
}

/// What every connected account spending in this currency is set to spend per day,
/// and has spent this month. A platform that cannot be read is an error, not a
/// zero: limits must not pass because a number was missing.
///
/// Meta is read from the workspace's Facebook connection. If it cannot be read and
/// the action is not on Meta, it counts as nothing: without ads access to Facebook
/// Soocify can run no Meta ads (same rule as soocify-backend).
pub(crate) async fn spend_in(
    state: &AppState,
    organization_id: Uuid,
    currency: &str,
    meta_required: bool,
) -> AppResult<(f64, f64)> {
    let mut committed = 0.0;
    let mut month = 0.0;
    match crate::modules::ads::meta::spend_in(state, organization_id, currency).await {
        Ok((c, m)) => {
            committed += c;
            month += m;
        }
        Err(e) if meta_required => return Err(e),
        Err(e) => tracing::debug!(error = %e, "Meta spend not counted"),
    }
    let http = http()?;
    for row in repo::active_connections(&state.db, organization_id).await? {
        let Ok(network) = Network::parse(&row.platform) else {
            // A platform this backend can't reach yet holds no spend Soocify started.
            continue;
        };
        let read = async {
            let ctx = context(state, organization_id, network).await?;
            let mut c = 0.0;
            let mut m = 0.0;
            for account in network.list_accounts(&http, &ctx).await? {
                if account.currency != currency {
                    continue;
                }
                c += network.committed_daily(&http, &ctx, &account.id).await?;
                m += network
                    .month_to_date_spend(&http, &ctx, &account.id)
                    .await?;
            }
            Ok::<_, AppError>((c, m))
        };
        let (c, m) = read.await.map_err(|e| {
            AppError::bad_request(format!(
                "Could not read {} spend to check your limits ({e}). Reconnect it or try again.",
                network.display_name()
            ))
        })?;
        committed += c;
        month += m;
    }
    Ok((committed, month))
}

pub(crate) struct SpendAction<'a> {
    pub platform: &'a str,
    pub name: &'a str,
    pub account_id: &'a str,
    pub currency: &'a str,
    pub object_id: Option<&'a str>,
    pub additional_daily: f64,
    pub campaign_daily: f64,
}

/// Refuse, and log the refusal, if this would break a spend limit.
pub(crate) async fn guard_spend(
    state: &AppState,
    organization_id: Uuid,
    actor: &Actor,
    a: SpendAction<'_>,
) -> AppResult<()> {
    let settings = limit_settings(&load_settings(state, organization_id).await?);
    let (committed_daily, month_to_date_spend) = if settings.has_any_limit() {
        spend_in(state, organization_id, a.currency, a.platform == "meta").await?
    } else {
        (0.0, 0.0)
    };
    let verdict = check_spend(
        &settings,
        actor.kind,
        &SpendPicture {
            currency: a.currency.to_string(),
            committed_daily,
            additional_daily: a.additional_daily,
            campaign_daily: a.campaign_daily,
            month_to_date_spend,
            days_left_in_month: days_left_in_month(today_utc()),
        },
    );
    if let Err(reason) = verdict {
        let mut entry = LogEntry::platform(a.platform, a.name, "blocked");
        entry.account = Some(a.account_id);
        entry.object = a.object_id;
        entry.amount = Some(a.campaign_daily);
        entry.currency = Some(a.currency);
        entry.message = Some(&reason);
        log(state, organization_id, actor, entry).await;
        return Err(AppError::bad_request(reason));
    }
    Ok(())
}

// ---- building and running ----------------------------------------------------------

pub async fn create_campaign(
    state: &AppState,
    organization_id: Uuid,
    actor: &Actor,
    platform: &str,
    mut input: AdCampaignInput,
) -> AppResult<Value> {
    if input.name.trim().is_empty() {
        return Err(AppError::bad_request("Give the campaign a name."));
    }
    if !(input.daily_budget.is_finite() && input.daily_budget > 0.0) {
        return Err(AppError::bad_request("dailyBudget must be more than 0."));
    }
    let network = Network::parse(platform)?;
    let (http, ctx, account) =
        own_account(state, organization_id, network, &input.account_id).await?;
    input.account_id = account.id.clone();

    let settings = load_settings(state, organization_id).await?;
    if let Some(max) = settings.max_campaign_daily_budget {
        if input.daily_budget > max {
            return Err(AppError::bad_request(format!(
                "The most any one campaign may spend is {max} {} a day.",
                settings.currency.as_deref().unwrap_or("")
            )));
        }
    }

    let detail =
        json!({ "name": input.name, "objective": input.objective, "targeting": input.targeting });
    let mut entry = LogEntry::new(network, "create_campaign", "ok");
    entry.account = Some(&account.id);
    entry.amount = Some(input.daily_budget);
    entry.currency = Some(&account.currency);
    entry.detail = Some(&detail);

    let campaign_id = match network
        .create_campaign(&http, &ctx, &input, &account.currency)
        .await
    {
        Ok(id) => id,
        Err(err) => {
            let msg = err.to_string();
            entry.outcome = "failed";
            entry.message = Some(&msg);
            log(state, organization_id, actor, entry).await;
            return Err(err);
        }
    };
    entry.object = Some(&campaign_id);
    log(state, organization_id, actor, entry).await;
    state.emit_org_changed(organization_id, &["ads"]);

    let mut out = json!({
        "platform": network.key(),
        "accountId": account.id,
        "campaignId": campaign_id,
        "currency": account.currency,
    });
    if !input.launch {
        merge(
            &mut out,
            json!({ "status": "PAUSED", "next": "Built paused. Launch it to start spending." }),
        );
        return Ok(out);
    }
    match launch(
        state,
        organization_id,
        actor,
        platform,
        &account.id,
        &campaign_id,
    )
    .await
    {
        Ok(launched) => merge(&mut out, launched),
        Err(err) => merge(
            &mut out,
            json!({ "status": "PAUSED", "launchRefused": err.to_string() }),
        ),
    }
    Ok(out)
}

fn merge(target: &mut Value, extra: Value) {
    if let (Value::Object(t), Value::Object(e)) = (target, extra) {
        t.extend(e);
    }
}

pub async fn launch(
    state: &AppState,
    organization_id: Uuid,
    actor: &Actor,
    platform: &str,
    account_id: &str,
    campaign_id: &str,
) -> AppResult<Value> {
    let network = Network::parse(platform)?;
    let (http, ctx, account) = own_account(state, organization_id, network, account_id).await?;
    let campaign = network
        .campaign_state(&http, &ctx, &account.id, campaign_id)
        .await?;
    if campaign.status == "ACTIVE" {
        return Ok(json!({
            "campaignId": campaign_id, "status": "ACTIVE", "dailyBudget": campaign.daily_budget,
            "currency": account.currency, "message": "Already running."
        }));
    }
    guard_spend(
        state,
        organization_id,
        actor,
        SpendAction {
            platform: network.key(),
            name: "launch",
            account_id: &account.id,
            currency: &account.currency,
            object_id: Some(campaign_id),
            additional_daily: campaign.daily_budget,
            campaign_daily: campaign.daily_budget,
        },
    )
    .await?;

    let mut entry = LogEntry::new(network, "launch", "ok");
    entry.account = Some(&account.id);
    entry.object = Some(campaign_id);
    entry.amount = Some(campaign.daily_budget);
    entry.currency = Some(&account.currency);
    if let Err(err) = network
        .set_status(&http, &ctx, &account.id, campaign_id, true)
        .await
    {
        let msg = err.to_string();
        entry.outcome = "failed";
        entry.message = Some(&msg);
        log(state, organization_id, actor, entry).await;
        return Err(err);
    }
    let detail = json!({ "name": campaign.name });
    entry.detail = Some(&detail);
    log(state, organization_id, actor, entry).await;
    state.emit_org_changed(organization_id, &["ads"]);
    Ok(json!({
        "campaignId": campaign_id, "status": "ACTIVE",
        "dailyBudget": campaign.daily_budget, "currency": account.currency
    }))
}

pub async fn pause(
    state: &AppState,
    organization_id: Uuid,
    actor: &Actor,
    platform: &str,
    account_id: &str,
    campaign_id: &str,
) -> AppResult<Value> {
    let network = Network::parse(platform)?;
    let (http, ctx, account) = own_account(state, organization_id, network, account_id).await?;
    network
        .set_status(&http, &ctx, &account.id, campaign_id, false)
        .await?;
    let mut entry = LogEntry::new(network, "pause", "ok");
    entry.account = Some(&account.id);
    entry.object = Some(campaign_id);
    log(state, organization_id, actor, entry).await;
    state.emit_org_changed(organization_id, &["ads"]);
    Ok(json!({ "campaignId": campaign_id, "status": "PAUSED" }))
}

pub async fn update_budget(
    state: &AppState,
    organization_id: Uuid,
    actor: &Actor,
    platform: &str,
    account_id: &str,
    campaign_id: &str,
    daily_budget: f64,
) -> AppResult<Value> {
    if !(daily_budget.is_finite() && daily_budget > 0.0) {
        return Err(AppError::bad_request("dailyBudget must be more than 0."));
    }
    let network = Network::parse(platform)?;
    let (http, ctx, account) = own_account(state, organization_id, network, account_id).await?;
    let campaign = network
        .campaign_state(&http, &ctx, &account.id, campaign_id)
        .await?;
    let before = campaign.daily_budget;
    let running = campaign.status == "ACTIVE";
    // Lowering a running campaign always may; raising, or setting one not yet running, is checked.
    if daily_budget > before || !running {
        guard_spend(
            state,
            organization_id,
            actor,
            SpendAction {
                platform: network.key(),
                name: "update_budget",
                account_id: &account.id,
                currency: &account.currency,
                object_id: Some(campaign_id),
                additional_daily: if running { daily_budget - before } else { 0.0 },
                campaign_daily: daily_budget,
            },
        )
        .await?;
    }
    network
        .set_daily_budget(
            &http,
            &ctx,
            &account.id,
            campaign_id,
            daily_budget,
            &account.currency,
        )
        .await?;
    let detail = json!({ "before": before, "after": daily_budget });
    let mut entry = LogEntry::new(network, "update_budget", "ok");
    entry.account = Some(&account.id);
    entry.object = Some(campaign_id);
    entry.amount = Some(daily_budget);
    entry.currency = Some(&account.currency);
    entry.detail = Some(&detail);
    log(state, organization_id, actor, entry).await;
    state.emit_org_changed(organization_id, &["ads"]);
    Ok(json!({
        "campaignId": campaign_id, "dailyBefore": before,
        "dailyAfter": daily_budget, "currency": account.currency
    }))
}

// ---- the log ------------------------------------------------------------------------

pub(crate) struct LogEntry<'a> {
    pub platform: &'a str,
    pub action: &'a str,
    pub outcome: &'a str,
    pub account: Option<&'a str>,
    pub object: Option<&'a str>,
    pub amount: Option<f64>,
    pub currency: Option<&'a str>,
    pub message: Option<&'a str>,
    pub detail: Option<&'a Value>,
}

impl<'a> LogEntry<'a> {
    fn new(network: Network, action: &'a str, outcome: &'a str) -> Self {
        Self::platform(network.key(), action, outcome)
    }

    pub(crate) fn platform(platform: &'a str, action: &'a str, outcome: &'a str) -> Self {
        Self {
            platform,
            action,
            outcome,
            account: None,
            object: None,
            amount: None,
            currency: None,
            message: None,
            detail: None,
        }
    }
}

/// Logging never fails the action it records.
pub(crate) async fn log(state: &AppState, organization_id: Uuid, actor: &Actor, e: LogEntry<'_>) {
    let result = repo::insert_action(
        &state.db,
        NewAction {
            organization_id,
            platform: e.platform,
            action: e.action,
            outcome: e.outcome,
            ad_account_id: e.account,
            object_id: e.object,
            amount: e.amount,
            currency: e.currency,
            actor_type: actor.kind.as_str(),
            actor_id: actor.id,
            actor_label: actor.label.as_deref(),
            message: e.message,
            detail: e.detail,
        },
    )
    .await;
    if let Err(err) = result {
        tracing::error!(action = e.action, error = %err, "could not log ad action");
    }
}

pub async fn list_actions(
    state: &AppState,
    organization_id: Uuid,
    limit: Option<i64>,
) -> AppResult<Value> {
    let limit = limit.unwrap_or(50).clamp(1, 200);
    Ok(json!(
        repo::list_actions(&state.db, organization_id, limit).await?
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn blank() -> SettingsRow {
        SettingsRow {
            currency: None,
            daily_limit: None,
            monthly_limit: None,
            max_campaign_daily_budget: None,
            ai_may_launch: true,
        }
    }

    fn dto(v: Value) -> UpdateSettingsDto {
        serde_json::from_value(v).unwrap()
    }

    #[test]
    fn settings_need_a_currency_once_a_limit_is_set() {
        assert!(apply_settings(blank(), dto(json!({ "dailyLimit": 50 }))).is_err());
        let s =
            apply_settings(blank(), dto(json!({ "dailyLimit": 50, "currency": "usd" }))).unwrap();
        assert_eq!(s.currency.as_deref(), Some("USD"));
        assert_eq!(s.daily_limit, Some(50.0));
    }

    #[test]
    fn null_clears_and_missing_keeps() {
        let mut s = blank();
        s.currency = Some("USD".into());
        s.daily_limit = Some(50.0);
        s.monthly_limit = Some(900.0);
        let s = apply_settings(s, dto(json!({ "dailyLimit": null }))).unwrap();
        assert_eq!(s.daily_limit, None);
        assert_eq!(s.monthly_limit, Some(900.0));
    }

    #[test]
    fn rejects_bad_values() {
        assert!(
            apply_settings(blank(), dto(json!({ "dailyLimit": -1, "currency": "USD" }))).is_err()
        );
        assert!(apply_settings(blank(), dto(json!({ "currency": "dollars" }))).is_err());
    }

    #[test]
    fn matches_accounts_by_id_or_prefix() {
        let accounts = vec![AdAccountRow {
            id: "123@x".into(),
            name: "A".into(),
            currency: "USD".into(),
            active: true,
        }];
        assert!(find_account(accounts.clone(), "123").is_some());
        assert!(find_account(accounts.clone(), "123@x").is_some());
        assert!(find_account(accounts, "999").is_none());
    }
}
