use crate::{config::{Config, IntegrationConfig}, db::Database};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::BTreeSet, time::Duration};

const NAME: &str = "Graine";
const TEMPLATE: &str = include_str!("../deploy/autobrr-webhook.json.tmpl");
pub(crate) const SERVICES: [&str; 3] = ["autobrr", "sonarr", "radarr"];

pub(crate) fn service<'a>(cfg: &'a Config, name: &str) -> Option<&'a IntegrationConfig> {
    match name { "autobrr" => Some(&cfg.autobrr), "sonarr" => Some(&cfg.sonarr), "radarr" => Some(&cfg.radarr), _ => None }
}
pub(crate) fn service_mut<'a>(cfg: &'a mut Config, name: &str) -> Option<&'a mut IntegrationConfig> {
    match name { "autobrr" => Some(&mut cfg.autobrr), "sonarr" => Some(&mut cfg.sonarr), "radarr" => Some(&mut cfg.radarr), _ => None }
}
fn key(cfg: &IntegrationConfig, db: &Database, name: &str, supplied: Option<&str>) -> Result<String> {
    let value = if let Some(path) = &cfg.api_key_file {
        ensure!(supplied.is_none(), "API key is managed externally");
        std::fs::read_to_string(path).context("Cannot read API key file")?
    } else if let Some(value) = supplied { value.to_owned() }
    else { db.integration_key(name)?.context("API key is required")? };
    ensure!(!value.trim().is_empty(), "API key is empty");
    Ok(value.trim().to_owned())
}

struct Api { agent: ureq::Agent, address: String, header: &'static str, key: String }
impl Api {
    fn new(cfg: &IntegrationConfig, db: &Database, name: &str, supplied: Option<&str>) -> Result<Self> {
        ensure!(!cfg.address.is_empty(), "Address is required");
        let agent = ureq::Agent::config_builder().timeout_global(Some(Duration::from_secs(15))).max_redirects(0).build().into();
        Ok(Self { agent, address: cfg.address.trim_end_matches('/').to_owned(), header: if name == "autobrr" { "X-API-Token" } else { "X-Api-Key" }, key: key(cfg, db, name, supplied)? })
    }
    fn get(&self, path: &str) -> Result<Value> {
        let mut response = self.agent.get(format!("{}{}", self.address, path)).header(self.header, &self.key).call().with_context(|| format!("GET {path} failed"))?;
        response.body_mut().read_json().with_context(|| format!("Invalid JSON from {path}"))
    }
    fn write(&self, path: &str, body: &Value, update: bool) -> Result<()> {
        let url = format!("{}{}", self.address, path);
        let response = if update { self.agent.put(&url).header(self.header, &self.key).send_json(body) }
            else { self.agent.post(&url).header(self.header, &self.key).send_json(body) };
        let response = response.with_context(|| format!("{} {path} failed", if update { "PUT" } else { "POST" }))?;
        ensure!(response.status().is_success(), "Unexpected response from {path}: {}", response.status());
        Ok(())
    }
    fn delete(&self, path: &str) -> Result<()> {
        let response = self.agent.delete(format!("{}{}", self.address, path)).header(self.header, &self.key).call().with_context(|| format!("DELETE {path} failed"))?;
        ensure!(response.status().is_success(), "Unexpected response from {path}: {}", response.status());
        Ok(())
    }
}

#[derive(Clone, Debug, Serialize)]
struct Filter { id: u64, name: String, selected: bool, connected: bool }
fn owned_action(a: &Value) -> bool {
    a["type"] == "WEBHOOK" && a["name"] == NAME && a["webhook_host"].as_str().is_some_and(|url| url.trim_end_matches('/').ends_with("/api/webhooks/autobrr"))
}
fn filter_plan(filters: &[Value], actions: &[Value], selection: Option<&[u64]>, callback: &str) -> Vec<Filter> {
    filters.iter().filter_map(|f| {
        let id = f["id"].as_u64()?;
        let selected = selection.map_or_else(|| f["enabled"] == true && actions.iter().any(|a| a["filter_id"] == id && a["type"] == "QBITTORRENT" && a["enabled"] == true), |ids| ids.contains(&id));
        let connected = actions.iter().any(|a| a["filter_id"] == id && owned_action(a) && a["enabled"] == true && a["webhook_host"] == callback && a["webhook_data"].as_str().is_some_and(|data| data.trim() == TEMPLATE.trim()));
        Some(Filter { id, name: f["name"].as_str()?.to_owned(), selected, connected })
    }).collect()
}

fn filter_actions(filter: &Value, detail: &Value) -> Result<Vec<Value>> {
    let id = filter["id"].as_u64().context("Invalid Autobrr filter ID")?;
    ensure!(detail["id"] == id, "Unexpected Autobrr filter response for {id}");
    let actions = match detail.get("actions") {
        Some(Value::Array(actions)) => actions.as_slice(),
        None | Some(Value::Null) if filter["actions_count"].as_u64() == Some(0) => &[],
        _ => anyhow::bail!("Missing actions for Autobrr filter {id}"),
    };
    if let Some(count) = filter["actions_count"].as_u64() {
        ensure!(count == actions.len() as u64, "Actions changed for Autobrr filter {id}; retry");
    }
    actions.iter().map(|action| {
        ensure!(action["id"].as_u64().is_some_and(|id| id > 0), "Invalid action ID in Autobrr filter {id}");
        ensure!(action["type"].is_string() && action["enabled"].is_boolean(), "Invalid action in Autobrr filter {id}");
        let mut action = action.clone();
        action["filter_id"] = json!(id);
        Ok(action)
    }).collect()
}

fn autobrr(api: &Api, callback: &str, selection: Option<&[u64]>, operation: Operation) -> Result<Value> {
    let filters = api.get("/api/filters")?;
    let filters = filters.as_array().context("Invalid Autobrr filters response")?;
    let mut actions = Vec::new();
    for filter in filters {
        let id = filter["id"].as_u64().context("Invalid Autobrr filter ID")?;
        let detail = api.get(&format!("/api/filters/{id}"))?;
        actions.extend(filter_actions(filter, &detail)?);
    }
    let plan = filter_plan(filters, &actions, selection, callback);
    if matches!(operation, Operation::Connect | Operation::Disconnect) {
        if let Some(ids) = selection { ensure!(ids.iter().all(|id| plan.iter().any(|f| f.id == *id)), "An Autobrr filter no longer exists"); }
        let selected: BTreeSet<_> = if operation == Operation::Disconnect { BTreeSet::new() } else { plan.iter().filter(|f| f.selected).map(|f| f.id).collect() };
        // Only actions named Graine and targeting our endpoint are owned by this integration.
        for id in &selected {
            let existing: Vec<_> = actions.iter().filter(|a| a["filter_id"] == *id && owned_action(a)).collect();
            let body = json!({"name":NAME,"type":"WEBHOOK","enabled":true,"filter_id":id,"webhook_host":callback,"webhook_type":"JSON","webhook_method":"POST","webhook_data":TEMPLATE,"webhook_headers":[]});
            if let Some(first) = existing.first() {
                let action_id = first["id"].as_u64().context("Invalid action ID")?;
                if !plan.iter().any(|f| f.id == *id && f.connected) || existing.len() > 1 { api.write(&format!("/api/actions/{action_id}"), &body, true)?; }
                for duplicate in existing.iter().skip(1) { let action_id = duplicate["id"].as_u64().context("Invalid action ID")?; api.delete(&format!("/api/actions/{action_id}"))?; }
            } else { api.write("/api/actions", &body, false)?; }
        }
        for action in actions.iter().filter(|a| owned_action(a) && !a["filter_id"].as_u64().is_some_and(|id| selected.contains(&id))) {
            let id = action["id"].as_u64().context("Invalid action ID")?;
            api.delete(&format!("/api/actions/{id}"))?;
        }
        return autobrr(api, callback, selection, Operation::Inspect);
    }
    let connected = plan.iter().filter(|f| f.connected).count();
    Ok(json!({"filters":plan,"connected":connected,"callback":callback}))
}

fn arr(api: &Api, callback: &str, operation: Operation) -> Result<Value> {
    let notifications = api.get("/api/v3/notification")?;
    let notifications = notifications.as_array().context("Invalid notification response")?;
    let owned: Vec<_> = notifications.iter().filter(|n| n["name"] == NAME && n["implementation"] == "Webhook" && n["fields"].as_array().is_some_and(|fields| fields.iter().any(|f| f["name"] == "url" && f["value"].as_str().is_some_and(|url| url.rsplit_once("/api/webhooks/").is_some_and(|(_, origin)| callback.ends_with(&format!("/api/webhooks/{origin}"))))))).collect();
    if operation == Operation::Disconnect {
        for n in owned { let id = n["id"].as_u64().context("Invalid notification ID")?; api.delete(&format!("/api/v3/notification/{id}"))?; }
        return arr(api, callback, Operation::Inspect);
    }
    let connected = owned.iter().any(|n| n["onGrab"] == true && n["fields"].as_array().is_some_and(|fields| fields.iter().any(|f| f["name"] == "url" && f["value"] == callback)));
    if operation == Operation::Connect {
        ensure!(!notifications.iter().any(|n| n["name"] == NAME && !owned.contains(&n)), "A different notification already uses the name Graine");
        if connected && owned.len() == 1 && owned[0].as_object().is_some_and(|obj| obj.iter().all(|(name, value)| !name.starts_with("on") || name == "onGrab" || value.as_bool() != Some(true)))
            && owned[0]["tags"].as_array().is_some_and(|tags| tags.is_empty())
            && owned[0]["fields"].as_array().is_some_and(|fields| fields.iter().any(|f| f["name"] == "method" && f["value"] == 1)) {
            return Ok(json!({"connected":true,"callback":callback}));
        }
        let schema = api.get("/api/v3/notification/schema")?;
        let mut body = schema.as_array().and_then(|schemas| schemas.iter().find(|n| n["implementation"] == "Webhook")).cloned().context("Webhook notification schema missing")?;
        body["name"] = json!(NAME);
        body["onGrab"] = json!(true);
        body["tags"] = json!([]);
        if let Some(obj) = body.as_object_mut() { for (name, value) in obj.iter_mut() { if name.starts_with("on") && name != "onGrab" && value.is_boolean() { *value = json!(false); } } }
        let fields = body["fields"].as_array_mut().context("Webhook fields missing")?;
        let mut url_found = false;
        for field in fields { match field["name"].as_str() { Some("url") => { field["value"] = json!(callback); url_found = true; }, Some("method") => field["value"] = json!(1), _ => {} } }
        ensure!(url_found, "Webhook URL field missing");
        if let Some(first) = owned.first() {
            let id = first["id"].as_u64().context("Invalid notification ID")?;
            body["id"] = json!(id);
            api.write(&format!("/api/v3/notification/{id}"), &body, true)?;
            for duplicate in owned.iter().skip(1) { let id = duplicate["id"].as_u64().context("Invalid notification ID")?; api.delete(&format!("/api/v3/notification/{id}"))?; }
        } else { api.write("/api/v3/notification", &body, false)?; }
        return arr(api, callback, Operation::Inspect);
    }
    Ok(json!({"connected":connected,"callback":callback}))
}

#[derive(Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all="lowercase")]
pub(crate) enum Operation { Inspect, Connect, Disconnect }
#[derive(Deserialize)]
pub(crate) struct Request {
    pub(crate) operation: Operation,
    pub(crate) address: Option<String>,
    pub(crate) api_key: Option<String>,
    pub(crate) webhook_address: Option<String>,
    pub(crate) filter_ids: Option<Vec<u64>>,
}

pub(crate) fn execute(cfg: &Config, db: &Database, name: &str, supplied: Option<&str>, operation: Operation) -> Result<Value> {
    if matches!(operation, Operation::Connect | Operation::Disconnect) { ensure!(cfg.apply && cfg.fixture_path.is_none(), "Enable Apply changes before modifying remote services"); }
    let integration = service(cfg, name).context("Unknown integration")?;
    let api = Api::new(integration, db, name, supplied)?;
    let callback = format!("{}/api/webhooks/{name}", cfg.webhook_address.trim_end_matches('/'));
    if name == "autobrr" { autobrr(&api, &callback, integration.filter_ids.as_deref(), operation) } else { arr(&api, &callback, operation) }
}

pub(crate) fn settings(cfg: &Config, db: &Database) -> Result<Value> {
    let mut result = serde_json::Map::new();
    for name in SERVICES {
        let value = service(cfg, name).unwrap();
        result.insert(name.into(), json!({"address":value.address,"key_locked":value.api_key_file.is_some(),"key_set":value.api_key_file.is_some() || db.integration_key(name)?.is_some(),"filter_ids":value.filter_ids,"last_received_at":db.last_acquisition(name)?}));
    }
    Ok(Value::Object(result))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reads_actions_without_filter_ids_from_filter_details() {
        let regular = json!({"id": 1, "name": "regular", "enabled": true, "actions_count": 1});
        let cross = json!({"id": 2, "name": "cross-seed", "enabled": true, "actions_count": 1});
        let mut actions = filter_actions(&regular, &json!({"id":1,"actions":[{"id":11,"type":"QBITTORRENT","enabled":true}]})).unwrap();
        actions.extend(filter_actions(&cross, &json!({"id":2,"actions":[{"id":12,"type":"WEBHOOK","enabled":true}]})).unwrap());
        let plan = filter_plan(&[regular.clone(),cross], &actions, None, "");
        assert!(plan[0].selected);
        assert!(!plan[1].selected);
        assert!(filter_actions(&regular, &json!({"id":1})).is_err());
        assert!(filter_actions(&json!({"id":3,"actions_count":0}), &json!({"id":3})).unwrap().is_empty());
    }
    #[test]
    fn selects_only_enabled_qbittorrent_actions() {
        let filters = vec![json!({"id":1,"name":"regular","enabled":true}),json!({"id":2,"name":"cross-seed","enabled":true}),json!({"id":3,"name":"disabled","enabled":false})];
        let actions = vec![json!({"filter_id":1,"type":"QBITTORRENT","enabled":true}),json!({"filter_id":2,"type":"WEBHOOK","enabled":true}),json!({"filter_id":3,"type":"QBITTORRENT","enabled":true})];
        let plan = filter_plan(&filters,&actions,None,"http://localhost/api/webhooks/autobrr");
        assert_eq!(plan.iter().filter(|f| f.selected).map(|f| f.id).collect::<Vec<_>>(),vec![1]);
        assert!(filter_plan(&filters,&actions,Some(&[2]),"")[1].selected);
        assert!(!owned_action(&json!({"type":"WEBHOOK","name":"Graine","webhook_host":"http://qui/api/cross-seed"})));
    }
}
