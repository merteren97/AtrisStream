use atris_core::{CloudAuthResult, CloudSyncResult, CloudSyncStatus};
use atris_storage::{AtrisStorage, CloudSession};
use serde::Deserialize;
use serde_json::{json, Value};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub const SUPABASE_URL: &str = "https://unlvqopiblwmjeeosyoj.supabase.co";
pub const SUPABASE_ANON_KEY: &str = "sb_publishable_mZ9btJVWDve6r_AT6xBoDA_UHCF0a_t";
pub const EMAIL_CONFIRM_REDIRECT_URL: &str =
    "https://merteren97.github.io/AtrisStream/auth-confirmed.html";

const REFRESH_LEEWAY_SECS: i64 = 60;

fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

#[derive(Debug, Clone)]
pub struct SupabaseSession {
    pub access_token: String,
    pub refresh_token: String,
    pub expires_at: i64,
    pub user_id: String,
    pub email: String,
}

#[derive(Deserialize)]
struct SupabaseUser {
    id: String,
    #[serde(default)]
    email: Option<String>,
}

#[derive(Deserialize)]
struct SupabaseAuthResponse {
    #[serde(default)]
    access_token: Option<String>,
    #[serde(default)]
    refresh_token: Option<String>,
    #[serde(default)]
    expires_at: Option<i64>,
    #[serde(default)]
    expires_in: Option<i64>,
    #[serde(default)]
    user: Option<SupabaseUser>,
}

#[derive(Deserialize)]
struct SupabaseErrorResponse {
    #[serde(default)]
    msg: Option<String>,
    #[serde(default)]
    message: Option<String>,
    #[serde(default)]
    error_description: Option<String>,
    #[serde(default)]
    error: Option<String>,
}

impl SupabaseErrorResponse {
    fn into_message(self, fallback: &str) -> String {
        self.error_description
            .or(self.msg)
            .or(self.message)
            .or(self.error)
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| fallback.to_string())
    }
}

pub struct CloudSyncClient {
    http: reqwest::Client,
    base_url: String,
    anon_key: String,
}

impl CloudSyncClient {
    pub fn new() -> Result<Self, String> {
        let http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(30))
            .build()
            .map_err(|e| format!("Failed to create cloud HTTP client: {e}"))?;
        Ok(Self {
            http,
            base_url: SUPABASE_URL.trim_end_matches('/').to_string(),
            anon_key: SUPABASE_ANON_KEY.to_string(),
        })
    }

    pub fn status(storage: &AtrisStorage) -> Result<CloudSyncStatus, String> {
        match storage.get_cloud_session().map_err(|e| e.to_string())? {
            Some(sess) => Ok(sess.to_status()),
            None => Ok(CloudSyncStatus::default()),
        }
    }

    fn parse_error_body(status: reqwest::StatusCode, text: &str) -> String {
        let fallback = format!("Cloud request failed with HTTP {}", status.as_u16());
        serde_json::from_str::<SupabaseErrorResponse>(text)
            .map(|e| e.into_message(&fallback))
            .unwrap_or_else(|_| {
                let trimmed = text.trim();
                if trimmed.is_empty() {
                    fallback
                } else {
                    trimmed.to_string()
                }
            })
    }

    fn extract_session(parsed: SupabaseAuthResponse, fallback_email: &str) -> Option<SupabaseSession> {
        let access_token = parsed.access_token.filter(|s| !s.trim().is_empty())?;
        let refresh_token = parsed.refresh_token.unwrap_or_default();
        let expires_at = parsed
            .expires_at
            .unwrap_or_else(|| now_secs() + parsed.expires_in.unwrap_or(3600));
        let (user_id, email) = match parsed.user {
            Some(u) => (
                u.id,
                u.email
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| fallback_email.to_string()),
            ),
            None => (String::new(), fallback_email.to_string()),
        };
        Some(SupabaseSession {
            access_token,
            refresh_token,
            expires_at,
            user_id,
            email,
        })
    }

    pub async fn sign_up(
        &self,
        storage: &AtrisStorage,
        email: &str,
        password: &str,
    ) -> Result<CloudAuthResult, String> {
        let email = email.trim();
        let url = format!("{}/auth/v1/signup", self.base_url);
        let resp = self
            .http
            .post(&url)
            .query(&[("redirect_to", EMAIL_CONFIRM_REDIRECT_URL)])
            .header("apikey", &self.anon_key)
            .json(&json!({ "email": email, "password": password }))
            .send()
            .await
            .map_err(|e| format!("Sign up request failed: {e}"))?;

        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            return Err(Self::parse_error_body(status, &text));
        }

        let parsed: SupabaseAuthResponse = serde_json::from_str(&text)
            .map_err(|e| format!("Invalid sign up response: {e}"))?;

        let Some(sess) = Self::extract_session(parsed, email) else {
            return Ok(CloudAuthResult {
                status: CloudSyncStatus {
                    signed_in: false,
                    email: Some(email.to_string()),
                    user_id: None,
                    last_synced_at: None,
                    last_error: None,
                },
                email_confirmation_required: true,
            });
        };

        storage
            .save_cloud_session(
                &sess.email,
                &sess.user_id,
                &sess.access_token,
                &sess.refresh_token,
                sess.expires_at,
            )
            .map_err(|e| e.to_string())?;

        Ok(CloudAuthResult {
            status: Self::status(storage)?,
            email_confirmation_required: false,
        })
    }

    pub async fn sign_in(
        &self,
        storage: &AtrisStorage,
        email: &str,
        password: &str,
    ) -> Result<CloudAuthResult, String> {
        let email = email.trim();
        let url = format!("{}/auth/v1/token?grant_type=password", self.base_url);
        let resp = self
            .http
            .post(&url)
            .header("apikey", &self.anon_key)
            .json(&json!({ "email": email, "password": password }))
            .send()
            .await
            .map_err(|e| format!("Sign in request failed: {e}"))?;

        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            return Err(Self::parse_error_body(status, &text));
        }

        let parsed: SupabaseAuthResponse = serde_json::from_str(&text)
            .map_err(|e| format!("Invalid sign in response: {e}"))?;
        let sess = Self::extract_session(parsed, email)
            .ok_or_else(|| "Sign in succeeded but no access token was returned".to_string())?;

        storage
            .save_cloud_session(
                &sess.email,
                &sess.user_id,
                &sess.access_token,
                &sess.refresh_token,
                sess.expires_at,
            )
            .map_err(|e| e.to_string())?;

        Ok(CloudAuthResult {
            status: Self::status(storage)?,
            email_confirmation_required: false,
        })
    }

    pub async fn refresh_session(&self, refresh_token: &str) -> Result<SupabaseSession, String> {
        let url = format!("{}/auth/v1/token?grant_type=refresh_token", self.base_url);
        let resp = self
            .http
            .post(&url)
            .header("apikey", &self.anon_key)
            .json(&json!({ "refresh_token": refresh_token }))
            .send()
            .await
            .map_err(|e| format!("Session refresh failed: {e}"))?;

        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            return Err(Self::parse_error_body(status, &text));
        }

        let parsed: SupabaseAuthResponse = serde_json::from_str(&text)
            .map_err(|e| format!("Invalid refresh response: {e}"))?;
        Self::extract_session(parsed, "")
            .ok_or_else(|| "Session refresh returned no access token".to_string())
    }

    async fn ensure_valid_session(
        &self,
        storage: &AtrisStorage,
    ) -> Result<CloudSession, String> {
        let sess = storage
            .get_cloud_session()
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Not signed in to Cloud Sync".to_string())?;

        let access = sess
            .access_token
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| "Not signed in to Cloud Sync".to_string())?;

        let expires_at = sess.expires_at.unwrap_or(0);
        if expires_at > 0 && expires_at <= now_secs() + REFRESH_LEEWAY_SECS {
            let refresh_token = sess
                .refresh_token
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .ok_or_else(|| "Cloud session expired; please sign in again".to_string())?;

            match self.refresh_session(refresh_token).await {
                Ok(refreshed) => {
                    let email = if refreshed.email.is_empty() {
                        sess.email.clone().unwrap_or_default()
                    } else {
                        refreshed.email
                    };
                    let user_id = if refreshed.user_id.is_empty() {
                        sess.user_id.clone().unwrap_or_default()
                    } else {
                        refreshed.user_id
                    };
                    storage
                        .save_cloud_session(
                            &email,
                            &user_id,
                            &refreshed.access_token,
                            &refreshed.refresh_token,
                            refreshed.expires_at,
                        )
                        .map_err(|e| e.to_string())?;
                    return storage
                        .get_cloud_session()
                        .map_err(|e| e.to_string())?
                        .ok_or_else(|| "Cloud session disappeared after refresh".to_string());
                }
                Err(err) => {
                    let _ = storage.update_cloud_sync_meta(None, Some(&err));
                    return Err(err);
                }
            }
        }

        let _ = access;
        Ok(sess)
    }

    pub async fn sign_out(&self, storage: &AtrisStorage) -> Result<CloudSyncStatus, String> {
        if let Ok(Some(sess)) = storage.get_cloud_session() {
            if let Some(access_token) = sess.access_token.filter(|s| !s.trim().is_empty()) {
                let url = format!("{}/auth/v1/logout", self.base_url);
                let _ = self
                    .http
                    .post(&url)
                    .header("apikey", &self.anon_key)
                    .bearer_auth(&access_token)
                    .send()
                    .await;
            }
        }
        storage.clear_cloud_session().map_err(|e| e.to_string())?;
        Ok(CloudSyncStatus::default())
    }

    pub async fn approve_device_code(
        &self,
        storage: &AtrisStorage,
        code: &str,
    ) -> Result<bool, String> {
        let trimmed_code = code.trim().to_uppercase();
        if trimmed_code.is_empty() {
            return Err("Device code cannot be empty".to_string());
        }
        let sess = self.ensure_valid_session(storage).await?;
        let access_token = sess
            .access_token
            .as_deref()
            .ok_or_else(|| "Not signed in to Cloud Sync".to_string())?;

        let session_payload = json!({
            "access_token": access_token,
            "refresh_token": sess.refresh_token.unwrap_or_default(),
            "expires_at": sess.expires_at.unwrap_or(0),
            "email": sess.email.unwrap_or_default(),
            "user_id": sess.user_id.unwrap_or_default(),
        });

        let url = format!("{}/rest/v1/rpc/approve_device_login_code", self.base_url);
        let resp = self
            .http
            .post(&url)
            .header("apikey", &self.anon_key)
            .bearer_auth(access_token)
            .json(&json!({
                "p_code": trimmed_code,
                "p_session_payload": session_payload,
            }))
            .send()
            .await
            .map_err(|e| format!("Failed to approve device code: {e}"))?;

        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            return Err(Self::parse_error_body(status, &text));
        }

        let ok = serde_json::from_str::<Value>(&text)
            .ok()
            .and_then(|v| v.get("ok").and_then(Value::as_bool))
            .unwrap_or(true);
        Ok(ok)
    }

    pub async fn sync_now(&self, storage: &AtrisStorage) -> Result<CloudSyncResult, String> {
        let sess = self.ensure_valid_session(storage).await?;
        let access_token = sess
            .access_token
            .as_deref()
            .ok_or_else(|| "Not signed in to Cloud Sync".to_string())?;
        let since_ms = sess.last_synced_at.unwrap_or(0);

        let (push_payload, pushed_count) = storage
            .export_cloud_push_payload(since_ms)
            .map_err(|e| e.to_string())?;

        // 1. Push local changes + tombstones
        let push_url = format!("{}/rest/v1/rpc/sync_push_batch", self.base_url);
        let push_resp = self
            .http
            .post(&push_url)
            .header("apikey", &self.anon_key)
            .bearer_auth(access_token)
            .json(&json!({ "payload": push_payload }))
            .send()
            .await
            .map_err(|e| {
                let msg = format!("Cloud push failed: {e}");
                let _ = storage.update_cloud_sync_meta(None, Some(&msg));
                msg
            })?;

        let push_status = push_resp.status();
        let push_text = push_resp.text().await.unwrap_or_default();
        if !push_status.is_success() {
            let msg = Self::parse_error_body(push_status, &push_text);
            let _ = storage.update_cloud_sync_meta(None, Some(&msg));
            return Err(msg);
        }

        // 2. Pull delta since last_synced_at
        let pull_url = format!("{}/rest/v1/rpc/sync_pull_since", self.base_url);
        let pull_resp = self
            .http
            .post(&pull_url)
            .header("apikey", &self.anon_key)
            .bearer_auth(access_token)
            .json(&json!({ "since_ms": since_ms }))
            .send()
            .await
            .map_err(|e| {
                let msg = format!("Cloud pull failed: {e}");
                let _ = storage.update_cloud_sync_meta(None, Some(&msg));
                msg
            })?;

        let pull_status = pull_resp.status();
        let pull_text = pull_resp.text().await.unwrap_or_default();
        if !pull_status.is_success() {
            let msg = Self::parse_error_body(pull_status, &pull_text);
            let _ = storage.update_cloud_sync_meta(None, Some(&msg));
            return Err(msg);
        }

        let pull_json: Value = serde_json::from_str(&pull_text).map_err(|e| {
            let msg = format!("Invalid cloud pull response: {e}");
            let _ = storage.update_cloud_sync_meta(None, Some(&msg));
            msg
        })?;

        let server_time_ms = pull_json
            .get("serverTimeMs")
            .and_then(Value::as_i64)
            .unwrap_or_else(|| {
                serde_json::from_str::<Value>(&push_text)
                    .ok()
                    .and_then(|v| v.get("serverTimeMs").and_then(Value::as_i64))
                    .unwrap_or(0)
            });

        let pulled_count = storage.apply_cloud_pull_payload(&pull_json).map_err(|e| {
            let msg = format!("Failed to apply cloud sync data: {e}");
            let _ = storage.update_cloud_sync_meta(None, Some(&msg));
            msg
        })?;

        storage
            .update_cloud_sync_meta(Some(server_time_ms), None)
            .map_err(|e| e.to_string())?;

        Ok(CloudSyncResult {
            pushed_count,
            pulled_count,
            server_time_ms,
            status: Self::status(storage)?,
        })
    }
}
