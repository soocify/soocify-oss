use std::collections::{HashMap, HashSet};

use chrono::Utc;
use serde_json::Value;
use sqlx::PgPool;
use uuid::Uuid;

use crate::error::{AppError, AppResult};

use super::{
    dto::{
        CreateLeadDto, InboxLeadView, LeadSettingsView, LeadStage, LeadStageInput, ListLeadsQuery,
        UpdateLeadDto, UpdateLeadSettingsDto,
    },
    model::{CreateLeadFromThreadParams, CreateLeadParams, LeadActivityMessage, UpdateLeadParams},
    repo,
};

pub fn default_stages() -> Vec<LeadStage> {
    vec![
        LeadStage {
            key: "new".into(),
            label: "New".into(),
            color: "slate".into(),
            kind: "open".into(),
        },
        LeadStage {
            key: "contacted".into(),
            label: "Contacted".into(),
            color: "sky".into(),
            kind: "open".into(),
        },
        LeadStage {
            key: "qualified".into(),
            label: "Qualified".into(),
            color: "violet".into(),
            kind: "open".into(),
        },
        LeadStage {
            key: "negotiation".into(),
            label: "Negotiation".into(),
            color: "amber".into(),
            kind: "open".into(),
        },
        LeadStage {
            key: "won".into(),
            label: "Won".into(),
            color: "emerald".into(),
            kind: "won".into(),
        },
        LeadStage {
            key: "lost".into(),
            label: "Lost".into(),
            color: "rose".into(),
            kind: "lost".into(),
        },
    ]
}

pub async fn list_leads(
    db: &PgPool,
    organization_id: Uuid,
    query: ListLeadsQuery,
) -> AppResult<Value> {
    let page = query.page.unwrap_or(1).max(1);
    let limit = query.limit.unwrap_or(25).clamp(1, 100);
    let offset = (page - 1) * limit;

    let status = query
        .status
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_lowercase);
    let search_pattern = query
        .search
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| format!("%{s}%"));

    let data = repo::list_leads(
        db,
        organization_id,
        status.as_deref(),
        query.assigned_to_user_id,
        search_pattern.as_deref(),
        limit,
        offset,
    )
    .await?;

    let total = repo::count_leads(
        db,
        organization_id,
        status.as_deref(),
        query.assigned_to_user_id,
        search_pattern.as_deref(),
    )
    .await?;

    let settings = load_lead_settings(db, organization_id).await?;
    let counts = compute_lead_counts(db, organization_id, &settings.stages).await?;

    Ok(serde_json::json!({
        "data": data,
        "total": total,
        "page": page,
        "limit": limit,
        "counts": counts,
    }))
}

pub async fn get_lead(db: &PgPool, organization_id: Uuid, id: Uuid) -> AppResult<InboxLeadView> {
    fetch_lead(db, organization_id, id).await
}

pub async fn create_lead(
    db: &PgPool,
    organization_id: Uuid,
    user_id: Uuid,
    body: CreateLeadDto,
) -> AppResult<InboxLeadView> {
    let name = body.name.trim().to_string();
    if name.is_empty() {
        return Err(AppError::bad_request("Lead name is required"));
    }

    if let Some(uid) = body.assigned_to_user_id {
        assert_org_member(db, organization_id, uid).await?;
    }

    let settings = load_lead_settings(db, organization_id).await?;
    let status = match body
        .status
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(s) => {
            let lower = s.to_ascii_lowercase();
            assert_valid_stage(&settings.stages, &lower)?;
            lower
        }
        None => settings
            .stages
            .first()
            .map(|s| s.key.clone())
            .unwrap_or_else(|| "new".into()),
    };

    let source = match body.source.as_deref().map(str::trim) {
        Some("auto") => "auto",
        _ => "manual",
    };

    let currency = body
        .currency
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_ascii_uppercase());
    if let Some(ref c) = currency {
        if c.len() != 3 || !c.chars().all(|ch| ch.is_ascii_alphabetic()) {
            return Err(AppError::bad_request(
                "Currency must be a 3-letter code like USD or EUR",
            ));
        }
    }

    let tags = clean_tags(body.tags.unwrap_or_default());
    let params = CreateLeadParams {
        organization_id,
        thread_id: body.thread_id,
        name,
        email: clean_opt_string(body.email),
        phone: clean_opt_string(body.phone),
        company: clean_opt_string(body.company),
        job_title: clean_opt_string(body.job_title),
        linkedin_url: clean_opt_string(body.linkedin_url).map(with_https_scheme),
        website: clean_opt_string(body.website).map(with_https_scheme),
        platform: clean_opt_string(body.platform),
        channel: clean_opt_string(body.channel),
        avatar_url: clean_opt_string(body.avatar_url),
        status,
        source,
        value: body.value,
        currency,
        notes: clean_opt_string(body.notes),
        tags,
        assigned_to_user_id: body.assigned_to_user_id,
        created_by_user_id: user_id,
    };

    repo::insert_lead(db, &params).await
}

pub async fn update_lead(
    db: &PgPool,
    organization_id: Uuid,
    id: Uuid,
    body: UpdateLeadDto,
) -> AppResult<InboxLeadView> {
    let existing = fetch_lead(db, organization_id, id).await?;

    let next_name = match body.name {
        Some(n) => {
            let trimmed = n.trim().to_string();
            if trimmed.is_empty() {
                return Err(AppError::bad_request("Lead name cannot be empty"));
            }
            trimmed
        }
        None => existing.name.clone(),
    };

    let next_email = match body.email {
        Some(v) => clean_opt_string(v),
        None => existing.email.clone(),
    };
    let next_phone = match body.phone {
        Some(v) => clean_opt_string(v),
        None => existing.phone.clone(),
    };
    let next_company = match body.company {
        Some(v) => clean_opt_string(v),
        None => existing.company.clone(),
    };
    let next_job_title = match body.job_title {
        Some(v) => clean_opt_string(v),
        None => existing.job_title.clone(),
    };
    let next_linkedin = match body.linkedin_url {
        Some(v) => clean_opt_string(v).map(with_https_scheme),
        None => existing.linkedin_url.clone(),
    };
    let next_website = match body.website {
        Some(v) => clean_opt_string(v).map(with_https_scheme),
        None => existing.website.clone(),
    };

    let mut status_changed = false;
    let next_status = match body
        .status
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(s) => {
            let lower = s.to_ascii_lowercase();
            let settings = load_lead_settings(db, organization_id).await?;
            assert_valid_stage(&settings.stages, &lower)?;
            if lower != existing.status {
                status_changed = true;
            }
            lower
        }
        None => existing.status.clone(),
    };

    let next_value = match body.value {
        Some(v) => v,
        None => existing.value,
    };

    let next_currency = match body.currency {
        Some(v) => {
            let c = clean_opt_string(v).map(|s| s.to_ascii_uppercase());
            if let Some(ref code) = c {
                if code.len() != 3 || !code.chars().all(|ch| ch.is_ascii_alphabetic()) {
                    return Err(AppError::bad_request(
                        "Currency must be a 3-letter code like USD or EUR",
                    ));
                }
            }
            c
        }
        None => existing.currency.clone(),
    };

    let next_notes = match body.notes {
        Some(v) => clean_opt_string(v),
        None => existing.notes.clone(),
    };
    let next_tags = match body.tags {
        Some(t) => clean_tags(t),
        None => existing.tags.clone(),
    };
    let next_assignee = match body.assigned_to_user_id {
        Some(Some(uid)) => {
            assert_org_member(db, organization_id, uid).await?;
            Some(uid)
        }
        Some(None) => None,
        None => existing.assigned_to_user_id,
    };
    let next_last_contact_at = if status_changed {
        Some(Utc::now())
    } else {
        existing.last_contact_at
    };

    let params = UpdateLeadParams {
        id,
        organization_id,
        name: next_name,
        email: next_email,
        phone: next_phone,
        company: next_company,
        job_title: next_job_title,
        linkedin_url: next_linkedin,
        website: next_website,
        status: next_status,
        value: next_value,
        currency: next_currency,
        notes: next_notes,
        tags: next_tags,
        assigned_to_user_id: next_assignee,
        last_contact_at: next_last_contact_at,
    };

    repo::update_lead(db, &params).await
}

pub async fn delete_lead(db: &PgPool, organization_id: Uuid, id: Uuid) -> AppResult<Value> {
    let affected = repo::delete_lead(db, organization_id, id).await?;
    if affected == 0 {
        return Err(AppError::not_found("Lead not found"));
    }

    Ok(serde_json::json!({
        "deleted": true,
        "id": id,
    }))
}

pub async fn get_settings(db: &PgPool, organization_id: Uuid) -> AppResult<LeadSettingsView> {
    load_lead_settings(db, organization_id).await
}

pub async fn update_settings(
    db: &PgPool,
    organization_id: Uuid,
    body: UpdateLeadSettingsDto,
) -> AppResult<LeadSettingsView> {
    let current = load_lead_settings(db, organization_id).await?;
    let auto_capture = body.auto_capture.unwrap_or(current.auto_capture);

    let ignored = match body.ignored {
        Some(list) => list
            .into_iter()
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| !s.is_empty())
            .take(200)
            .collect::<Vec<_>>(),
        None => current.ignored.clone(),
    };

    let mut move_from: Vec<String> = Vec::new();
    let stages = match body.stages {
        Some(inputs) => {
            if inputs.is_empty() || inputs.len() > 12 {
                return Err(AppError::bad_request(
                    "Pipeline must have between 1 and 12 stages",
                ));
            }
            let normalized = normalize_stages(inputs)?;
            let kept: HashSet<&str> = normalized.iter().map(|s| s.key.as_str()).collect();
            let removed: Vec<&LeadStage> = current
                .stages
                .iter()
                .filter(|s| !kept.contains(s.key.as_str()))
                .collect();

            if !removed.is_empty() {
                let counts = compute_lead_counts(db, organization_id, &current.stages).await?;
                let occupied: Vec<&LeadStage> = removed
                    .into_iter()
                    .filter(|s| counts.get(&s.key).copied().unwrap_or(0) > 0)
                    .collect();

                if !occupied.is_empty() {
                    let target = body
                        .move_removed_to
                        .as_deref()
                        .map(str::trim)
                        .filter(|t| kept.contains(*t));
                    if target.is_none() {
                        let summary: Vec<String> = occupied
                            .iter()
                            .map(|s| {
                                format!(
                                    "{} ({})",
                                    s.label,
                                    counts.get(&s.key).copied().unwrap_or(0)
                                )
                            })
                            .collect();
                        return Err(AppError::bad_request(format!(
                            "Some removed stages still have leads: {}. Choose a stage to move them to.",
                            summary.join(", ")
                        )));
                    }
                    move_from = occupied.into_iter().map(|s| s.key.clone()).collect();
                }
            }
            normalized
        }
        None => current.stages.clone(),
    };

    let flows = body.flows.unwrap_or(current.flows);

    let stages_json = serde_json::to_value(&stages).unwrap_or_else(|_| Value::Array(Vec::new()));
    let ignored_json = serde_json::to_value(&ignored).unwrap_or_else(|_| Value::Array(Vec::new()));
    let move_target = body.move_removed_to.as_deref().map(str::trim);

    repo::save_lead_settings(
        db,
        organization_id,
        auto_capture,
        &stages_json,
        &ignored_json,
        &flows,
        &move_from,
        move_target,
    )
    .await?;

    Ok(LeadSettingsView {
        auto_capture,
        stages,
        ignored,
        flows,
    })
}

pub async fn lead_emails(db: &PgPool, organization_id: Uuid, id: Uuid) -> AppResult<Value> {
    let lead = fetch_lead(db, organization_id, id).await?;
    let Some(email) = lead
        .email
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_lowercase)
    else {
        return Ok(serde_json::json!({ "threads": [] }));
    };

    let threads =
        repo::list_lead_email_threads(db, organization_id, &email, &lead.id.to_string()).await?;
    if threads.is_empty() {
        return Ok(serde_json::json!({ "threads": [] }));
    }

    let thread_ids: Vec<Uuid> = threads.iter().map(|t| t.id).collect();
    let messages = repo::fetch_thread_messages_batch(db, &thread_ids).await?;

    let out: Vec<Value> = threads
        .into_iter()
        .map(|t| {
            let msgs: Vec<&LeadActivityMessage> =
                messages.iter().filter(|m| m.thread_id == t.id).collect();
            serde_json::json!({
                "id": t.id,
                "subject": t.subject,
                "status": t.status,
                "participantName": t.participant_name,
                "participantExternalId": t.participant_external_id,
                "lastMessageAt": t.last_message_at,
                "messages": msgs,
            })
        })
        .collect();

    Ok(serde_json::json!({ "threads": out }))
}

pub async fn lead_activity(db: &PgPool, organization_id: Uuid, id: Uuid) -> AppResult<Value> {
    let lead = fetch_lead(db, organization_id, id).await?;
    let email_lower = lead
        .email
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_lowercase);

    let threads = repo::list_lead_activity_threads(
        db,
        organization_id,
        &lead.id.to_string(),
        lead.thread_id,
        email_lower.as_deref(),
    )
    .await?;

    if threads.is_empty() {
        return Ok(serde_json::json!({ "threads": [] }));
    }

    let thread_ids: Vec<Uuid> = threads.iter().map(|t| t.id).collect();
    let messages = repo::fetch_thread_messages_batch(db, &thread_ids).await?;

    let out: Vec<Value> = threads
        .into_iter()
        .map(|t| {
            let msgs: Vec<&LeadActivityMessage> =
                messages.iter().filter(|m| m.thread_id == t.id).collect();
            serde_json::json!({
                "id": t.id,
                "platform": t.platform,
                "channel": t.channel,
                "subject": t.subject,
                "participantName": t.participant_name,
                "status": t.status,
                "lastMessageAt": t.last_message_at,
                "messages": msgs,
            })
        })
        .collect();

    Ok(serde_json::json!({ "threads": out }))
}

pub async fn get_thread_lead(
    db: &PgPool,
    organization_id: Uuid,
    thread_id: Uuid,
) -> AppResult<Value> {
    let lead = repo::find_lead_by_thread(db, organization_id, thread_id).await?;
    Ok(serde_json::json!({ "lead": lead }))
}

pub async fn create_lead_from_thread(
    db: &PgPool,
    organization_id: Uuid,
    user_id: Uuid,
    thread_id: Uuid,
) -> AppResult<(InboxLeadView, bool)> {
    // Return existing lead if thread was already saved.
    if let Some(existing) = repo::find_lead_by_thread(db, organization_id, thread_id).await? {
        return Ok((existing, false));
    }

    let thread = repo::find_thread_summary(db, organization_id, thread_id)
        .await?
        .ok_or_else(|| AppError::not_found("Conversation not found"))?;

    let settings = load_lead_settings(db, organization_id).await?;
    let initial_stage = settings
        .stages
        .first()
        .map(|s| s.key.clone())
        .unwrap_or_else(|| "new".into());

    let name: String = thread
        .participant_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Unknown")
        .chars()
        .take(200)
        .collect();

    let email = if thread.platform == "email" {
        thread
            .participant_external_id
            .as_deref()
            .map(str::trim)
            .filter(|s| s.contains('@'))
            .map(str::to_ascii_lowercase)
    } else {
        None
    };

    let avatar_url = thread
        .participant_avatar_url
        .map(|s| s.chars().take(1000).collect::<String>());

    let params = CreateLeadFromThreadParams {
        organization_id,
        thread_id: thread.id,
        name,
        email,
        platform: thread.platform,
        channel: thread.channel,
        avatar_url,
        status: initial_stage,
        created_by_user_id: user_id,
        last_message_at: thread.last_message_at,
    };

    let lead = repo::insert_lead_from_thread(db, &params).await?;
    Ok((lead, true))
}

async fn fetch_lead(db: &PgPool, organization_id: Uuid, id: Uuid) -> AppResult<InboxLeadView> {
    repo::find_lead(db, organization_id, id)
        .await?
        .ok_or_else(|| AppError::not_found("Lead not found"))
}

async fn load_lead_settings(db: &PgPool, organization_id: Uuid) -> AppResult<LeadSettingsView> {
    let row = repo::find_lead_settings(db, organization_id).await?;

    let Some(r) = row else {
        return Ok(LeadSettingsView {
            auto_capture: true,
            stages: default_stages(),
            ignored: Vec::new(),
            flows: Value::Array(Vec::new()),
        });
    };

    let parsed_stages: Vec<LeadStage> = serde_json::from_value(r.stages).unwrap_or_default();
    let stages = if parsed_stages.is_empty() {
        default_stages()
    } else {
        parsed_stages
    };
    let ignored: Vec<String> = serde_json::from_value(r.ignored).unwrap_or_default();
    let flows = if r.flows.is_array() {
        r.flows
    } else {
        Value::Array(Vec::new())
    };

    Ok(LeadSettingsView {
        auto_capture: r.auto_capture,
        stages,
        ignored,
        flows,
    })
}

async fn compute_lead_counts(
    db: &PgPool,
    organization_id: Uuid,
    stages: &[LeadStage],
) -> AppResult<HashMap<String, i64>> {
    let rows = repo::count_leads_by_status(db, organization_id).await?;

    let mut counts: HashMap<String, i64> = HashMap::new();
    for s in stages {
        counts.insert(s.key.clone(), 0);
    }
    let mut all = 0_i64;
    for (status, count) in rows {
        *counts.entry(status).or_insert(0) += count;
        all += count;
    }
    counts.insert("all".into(), all);
    Ok(counts)
}

async fn assert_org_member(db: &PgPool, organization_id: Uuid, user_id: Uuid) -> AppResult<()> {
    if !repo::is_org_member(db, organization_id, user_id).await? {
        return Err(AppError::bad_request(
            "Assigned user is not a member of this organization",
        ));
    }
    Ok(())
}

fn assert_valid_stage(stages: &[LeadStage], key: &str) -> AppResult<()> {
    if stages.iter().any(|s| s.key == key) {
        Ok(())
    } else {
        Err(AppError::bad_request(format!("Unknown stage: {key}")))
    }
}

fn normalize_stages(inputs: Vec<LeadStageInput>) -> AppResult<Vec<LeadStage>> {
    const COLORS: &[&str] = &[
        "slate", "sky", "violet", "amber", "orange", "pink", "teal", "emerald", "rose",
    ];
    const MAX_STAGES: usize = 32;
    if inputs.len() > MAX_STAGES {
        return Err(AppError::bad_request("Cannot define more than 32 stages"));
    }
    let mut seen: HashSet<String> = HashSet::new();
    let mut out = Vec::new();

    for item in inputs {
        let label = item.label.trim();
        if label.is_empty() || label.len() > 40 {
            return Err(AppError::bad_request(
                "Each stage label must be 1 to 40 characters",
            ));
        }

        let raw_key = item
            .key
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_ascii_lowercase)
            .unwrap_or_else(|| slug_stage_key(label));

        if raw_key.is_empty()
            || raw_key.len() > 20
            || !raw_key
                .chars()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')
        {
            return Err(AppError::bad_request(format!(
                "Invalid stage key: {raw_key}"
            )));
        }
        if !seen.insert(raw_key.clone()) {
            return Err(AppError::bad_request(format!(
                "Duplicate stage key: {raw_key}"
            )));
        }

        let color = item
            .color
            .as_deref()
            .filter(|c| COLORS.contains(c))
            .unwrap_or("slate")
            .to_string();
        let kind = match item.kind.as_deref() {
            Some("won") => "won",
            Some("lost") => "lost",
            _ => "open",
        }
        .to_string();

        out.push(LeadStage {
            key: raw_key,
            label: label.to_string(),
            color,
            kind,
        });
    }

    Ok(out)
}

fn slug_stage_key(label: &str) -> String {
    let mut out = String::new();
    let mut prev_sep = false;
    for ch in label.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            prev_sep = false;
        } else if !prev_sep && !out.is_empty() {
            out.push('_');
            prev_sep = true;
        }
        if out.len() >= 20 {
            break;
        }
    }
    out.trim_end_matches('_').to_string()
}

fn clean_opt_string(input: Option<String>) -> Option<String> {
    input
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn with_https_scheme(url: String) -> String {
    if url.starts_with("http://") || url.starts_with("https://") {
        url
    } else {
        format!("https://{url}")
    }
}

fn clean_tags(tags: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for t in tags {
        let trimmed = t.trim();
        if trimmed.is_empty() || trimmed.len() > 40 {
            continue;
        }
        let key = trimmed.to_ascii_lowercase();
        if seen.insert(key) {
            out.push(trimmed.to_string());
        }
        if out.len() >= 20 {
            break;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::{clean_tags, default_stages, slug_stage_key};

    #[test]
    fn default_stages_are_populated() {
        let stages = default_stages();
        assert_eq!(stages.len(), 6);
        assert_eq!(stages[0].key, "new");
        assert_eq!(stages[4].kind, "won");
        assert_eq!(stages[5].kind, "lost");
    }

    #[test]
    fn cleans_and_deduplicates_tags() {
        let tags = clean_tags(vec![
            " VIP ".into(),
            "vip".into(),
            "".into(),
            "Enterprise".into(),
        ]);
        assert_eq!(tags, vec!["VIP".to_string(), "Enterprise".to_string()]);
    }

    #[test]
    fn generates_valid_stage_keys() {
        assert_eq!(slug_stage_key("Follow Up!"), "follow_up");
    }
}
