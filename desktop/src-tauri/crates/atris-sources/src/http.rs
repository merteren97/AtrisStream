use crate::provider::SourceError;
use reqwest::header::{
    HeaderMap, HeaderName, HeaderValue, ACCEPT_LANGUAGE, CONTENT_TYPE, USER_AGENT,
};
use serde::Serialize;
use std::collections::HashMap;
use std::time::Duration;

pub const DEFAULT_USER_AGENT: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
pub const DEFAULT_ACCEPT_LANGUAGE: &str = "en-US,en;q=0.9";

#[derive(Debug, Clone, Serialize)]
pub struct HttpResponseData {
    pub status: u16,
    pub headers: HashMap<String, String>,
    pub body: String,
}

#[derive(Clone)]
pub struct HttpClient {
    client: reqwest::Client,
}

impl HttpClient {
    pub fn new() -> Self {
        let client = reqwest::Client::builder()
            .cookie_store(true)
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(30))
            .user_agent(DEFAULT_USER_AGENT)
            .build()
            .expect("failed to build reqwest client");
        Self { client }
    }

    pub async fn get_text(
        &self,
        url: &str,
        headers: &HashMap<String, String>,
    ) -> Result<String, SourceError> {
        let req = self.client.get(url).headers(build_header_map(headers));
        let resp = req.send().await?;
        let status = resp.status();
        if !status.is_success() {
            return Err(SourceError::Network(format!(
                "HTTP {} for {}",
                status.as_u16(),
                url
            )));
        }
        Ok(resp.text().await?)
    }

    pub async fn get_text_with_limit(
        &self,
        url: &str,
        headers: &HashMap<String, String>,
        max_bytes: usize,
    ) -> Result<String, SourceError> {
        let req = self.client.get(url).headers(build_header_map(headers));
        let mut resp = req.send().await?;
        let status = resp.status();
        if !status.is_success() {
            return Err(SourceError::Network(format!(
                "HTTP {} for {}",
                status.as_u16(),
                url
            )));
        }
        if let Some(len) = resp.content_length() {
            if len > max_bytes as u64 {
                return Err(SourceError::Network(format!(
                    "Response size ({len} bytes) exceeds limit of {max_bytes} bytes for {url}"
                )));
            }
        }
        let mut buf = Vec::new();
        while let Some(chunk) = resp.chunk().await? {
            if buf.len() + chunk.len() > max_bytes {
                return Err(SourceError::Network(format!(
                    "Response body exceeds limit of {max_bytes} bytes for {url}"
                )));
            }
            buf.extend_from_slice(&chunk);
        }
        String::from_utf8(buf)
            .map_err(|e| SourceError::Network(format!("Invalid UTF-8 response from {url}: {e}")))
    }

    pub async fn post_text(
        &self,
        url: &str,
        body: &str,
        content_type: &str,
        headers: &HashMap<String, String>,
    ) -> Result<String, SourceError> {
        let mut hdrs = build_header_map(headers);
        if !hdrs.contains_key(CONTENT_TYPE) && !content_type.trim().is_empty() {
            if let Ok(ct) = HeaderValue::from_str(content_type) {
                hdrs.insert(CONTENT_TYPE, ct);
            }
        }
        let resp = self
            .client
            .post(url)
            .headers(hdrs)
            .body(body.to_string())
            .send()
            .await?;
        let status = resp.status();
        if !status.is_success() {
            return Err(SourceError::Network(format!(
                "HTTP {} for {}",
                status.as_u16(),
                url
            )));
        }
        Ok(resp.text().await?)
    }

    pub async fn get_response(
        &self,
        url: &str,
        headers: &HashMap<String, String>,
    ) -> Result<HttpResponseData, SourceError> {
        let resp = self
            .client
            .get(url)
            .headers(build_header_map(headers))
            .send()
            .await?;
        read_response_data(resp).await
    }

    pub async fn post_response(
        &self,
        url: &str,
        body: &str,
        content_type: &str,
        headers: &HashMap<String, String>,
    ) -> Result<HttpResponseData, SourceError> {
        let mut hdrs = build_header_map(headers);
        if !hdrs.contains_key(CONTENT_TYPE) && !content_type.trim().is_empty() {
            if let Ok(ct) = HeaderValue::from_str(content_type) {
                hdrs.insert(CONTENT_TYPE, ct);
            }
        }
        let resp = self
            .client
            .post(url)
            .headers(hdrs)
            .body(body.to_string())
            .send()
            .await?;
        read_response_data(resp).await
    }
}

async fn read_response_data(resp: reqwest::Response) -> Result<HttpResponseData, SourceError> {
    let status = resp.status().as_u16();
    let mut headers = HashMap::new();
    for (name, value) in resp.headers() {
        let key = name.as_str().to_ascii_lowercase();
        let val = value.to_str().unwrap_or_default().to_string();
        if key == "set-cookie" {
            headers
                .entry(key)
                .and_modify(|existing: &mut String| {
                    existing.push('\n');
                    existing.push_str(&val);
                })
                .or_insert(val);
        } else {
            headers.insert(key, val);
        }
    }
    let body = resp.text().await?;
    Ok(HttpResponseData {
        status,
        headers,
        body,
    })
}

impl Default for HttpClient {
    fn default() -> Self {
        Self::new()
    }
}

fn build_header_map(headers: &HashMap<String, String>) -> HeaderMap {
    let mut map = HeaderMap::new();
    for (k, v) in headers {
        if let (Ok(name), Ok(val)) = (
            HeaderName::from_bytes(k.as_bytes()),
            HeaderValue::from_str(v),
        ) {
            map.insert(name, val);
        }
    }
    if !map.contains_key(USER_AGENT) {
        if let Ok(ua) = HeaderValue::from_str(DEFAULT_USER_AGENT) {
            map.insert(USER_AGENT, ua);
        }
    }
    if !map.contains_key(ACCEPT_LANGUAGE) {
        if let Ok(lang) = HeaderValue::from_str(DEFAULT_ACCEPT_LANGUAGE) {
            map.insert(ACCEPT_LANGUAGE, lang);
        }
    }
    map
}
