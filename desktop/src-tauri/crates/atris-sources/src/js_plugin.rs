use crate::http::HttpClient;
use crate::provider::{MediaProvider, SourceError};
use async_trait::async_trait;
use atris_core::{
    BrowseFilter, BrowsePreset, Episode, HomeSection, MediaCard, MediaDetails, MediaType,
    PagedResult, ProviderManifest, StreamResult,
};
use regex::Regex;
use rquickjs::function::Opt;
use rquickjs::{Context, Ctx, Exception, Function, Object, Runtime};
use serde::Deserialize;
use serde_json::Value;
use std::collections::HashMap;
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::oneshot;

const JS_MEMORY_LIMIT_BYTES: usize = 64 * 1024 * 1024;
const JS_CPU_TIMEOUT_SECS: u64 = 15;
const JS_EVAL_DEADLINE_SECS: u64 = 45;
const JS_HTTP_TIMEOUT_SECS: u64 = 15;

struct EvalTimer {
    active: bool,
    cpu_used: Duration,
    cpu_resumed_at: Option<Instant>,
    eval_started_at: Instant,
}

impl EvalTimer {
    fn new() -> Self {
        Self {
            active: false,
            cpu_used: Duration::ZERO,
            cpu_resumed_at: None,
            eval_started_at: Instant::now(),
        }
    }

    fn start(&mut self) {
        let now = Instant::now();
        self.active = true;
        self.cpu_used = Duration::ZERO;
        self.cpu_resumed_at = Some(now);
        self.eval_started_at = now;
    }

    fn finish(&mut self) {
        self.active = false;
        self.cpu_resumed_at = None;
    }

    fn pause_cpu(&mut self) {
        if let Some(resumed) = self.cpu_resumed_at.take() {
            self.cpu_used += resumed.elapsed();
        }
    }

    fn resume_cpu(&mut self) {
        if self.active && self.cpu_resumed_at.is_none() {
            self.cpu_resumed_at = Some(Instant::now());
        }
    }

    fn is_timed_out(&self) -> bool {
        if !self.active {
            return false;
        }
        let cpu_elapsed = self.cpu_used
            + self
                .cpu_resumed_at
                .map(|t| t.elapsed())
                .unwrap_or(Duration::ZERO);
        cpu_elapsed > Duration::from_secs(JS_CPU_TIMEOUT_SECS)
            || self.eval_started_at.elapsed() > Duration::from_secs(JS_EVAL_DEADLINE_SECS)
    }
}

struct CpuPauseGuard {
    timer: Arc<Mutex<EvalTimer>>,
}

impl CpuPauseGuard {
    fn enter(timer: &Arc<Mutex<EvalTimer>>) -> Self {
        if let Ok(mut guard) = timer.lock() {
            guard.pause_cpu();
        }
        Self {
            timer: Arc::clone(timer),
        }
    }
}

impl Drop for CpuPauseGuard {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.timer.lock() {
            guard.resume_cpu();
        }
    }
}

fn run_http_io<F, T>(
    handle: &tokio::runtime::Handle,
    timer: &Arc<Mutex<EvalTimer>>,
    fut: F,
) -> Result<T, SourceError>
where
    F: std::future::Future<Output = Result<T, SourceError>>,
{
    let _guard = CpuPauseGuard::enter(timer);
    match handle.block_on(async {
        tokio::time::timeout(Duration::from_secs(JS_HTTP_TIMEOUT_SECS), fut).await
    }) {
        Ok(res) => res,
        Err(_) => Err(SourceError::Network(format!(
            "HTTP request timed out after {JS_HTTP_TIMEOUT_SECS}s"
        ))),
    }
}

const HTTP_SHIM: &str = r#"
function httpGet(url, headersJson) {
    return atrisHttp.get(url, headersJson || "{}");
}
function httpPost(url, body, headersJson) {
    return atrisHttp.post(url, body, "", headersJson || "{}");
}
function httpGetResponse(url, headersJson) {
    return JSON.parse(atrisHttp.getResponse(url, headersJson || "{}"));
}
function httpPostResponse(url, body, headersJson) {
    return JSON.parse(atrisHttp.postResponse(url, body, "", headersJson || "{}"));
}
if (typeof globalThis.atob === 'undefined') {
    globalThis.atob = function(input) {
        var chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
        var str = String(input).replace(/[\t\n\f\r ]+/g, '').replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '');
        if (str.length % 4 === 1) throw new Error('Invalid base64 string');
        var out = '';
        for (var i = 0; i < str.length; i += 4) {
            var c0 = chars.indexOf(str.charAt(i));
            var c1 = chars.indexOf(str.charAt(i + 1));
            var c2 = i + 2 < str.length ? chars.indexOf(str.charAt(i + 2)) : -1;
            var c3 = i + 3 < str.length ? chars.indexOf(str.charAt(i + 3)) : -1;
            if (c0 < 0 || c1 < 0) throw new Error('Invalid base64 character');
            out += String.fromCharCode((c0 << 2) | (c1 >> 4));
            if (c2 >= 0) out += String.fromCharCode(((c1 & 15) << 4) | (c2 >> 2));
            if (c3 >= 0) out += String.fromCharCode(((c2 & 3) << 6) | c3);
        }
        return out;
    };
}
if (typeof globalThis.btoa === 'undefined') {
    globalThis.btoa = function(input) {
        var chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
        var str = String(input);
        var out = '';
        for (var i = 0; i < str.length; i += 3) {
            var b0 = str.charCodeAt(i);
            var b1 = i + 1 < str.length ? str.charCodeAt(i + 1) : -1;
            var b2 = i + 2 < str.length ? str.charCodeAt(i + 2) : -1;
            if (b0 > 255 || b1 > 255 || b2 > 255) throw new Error('btoa: character out of range');
            out += chars.charAt(b0 >> 2);
            out += chars.charAt(((b0 & 3) << 4) | (b1 >= 0 ? (b1 >> 4) : 0));
            out += b1 >= 0 ? chars.charAt(((b1 & 15) << 2) | (b2 >= 0 ? (b2 >> 6) : 0)) : '=';
            out += b2 >= 0 ? chars.charAt(b2 & 63) : '=';
        }
        return out;
    };
}
"#;

enum JsCommand {
    Eval {
        expression: String,
        reply: oneshot::Sender<Result<String, SourceError>>,
    },
    Shutdown,
}

pub struct JsPluginProvider {
    manifest: ProviderManifest,
    browse_presets: Vec<BrowsePreset>,
    tx: mpsc::Sender<JsCommand>,
}

impl JsPluginProvider {
    pub fn new(manifest: ProviderManifest, script: String, http: HttpClient) -> Self {
        let browse_presets = Self::extract_browse_presets(&script);
        let (tx, rx) = mpsc::channel::<JsCommand>();
        let rt_handle = tokio::runtime::Handle::try_current().ok();
        let thread_name = format!("QuickJs-{}", manifest.id);

        std::thread::Builder::new()
            .name(thread_name)
            .spawn(move || {
                let fallback_rt = if rt_handle.is_none() {
                    tokio::runtime::Builder::new_current_thread()
                        .enable_all()
                        .build()
                        .ok()
                } else {
                    None
                };
                let handle = rt_handle
                    .or_else(|| fallback_rt.as_ref().map(|r| r.handle().clone()))
                    .expect("failed to acquire tokio runtime handle for QuickJS");

                let eval_timer = Arc::new(Mutex::new(EvalTimer::new()));
                let Ok(runtime) = Runtime::new() else {
                    return;
                };
                runtime.set_memory_limit(JS_MEMORY_LIMIT_BYTES);
                let timer_ref = Arc::clone(&eval_timer);
                runtime.set_interrupt_handler(Some(Box::new(move || {
                    timer_ref
                        .lock()
                        .map(|t| t.is_timed_out())
                        .unwrap_or(false)
                })));

                let Ok(ctx) = Context::full(&runtime) else {
                    return;
                };

                if let Ok(mut guard) = eval_timer.lock() {
                    guard.start();
                }
                let init_ok = ctx.with(|ctx| -> rquickjs::Result<()> {
                    let atris_http = Object::new(ctx.clone())?;

                    let http_get = http.clone();
                    let handle_get = handle.clone();
                    let timer_get = Arc::clone(&eval_timer);
                    atris_http.set(
                        "get",
                        Function::new(
                            ctx.clone(),
                            move |ctx: Ctx<'_>,
                                  url: String,
                                  headers_json: Opt<String>|
                                  -> rquickjs::Result<String> {
                                let hdrs = parse_headers(headers_json.0.as_deref());
                                run_http_io(&handle_get, &timer_get, http_get.get_text(&url, &hdrs))
                                    .map_err(|e| {
                                        Exception::throw_message(
                                            &ctx,
                                            &format!("atrisHttp.get failed: {e}"),
                                        )
                                    })
                            },
                        )?,
                    )?;

                    let http_post = http.clone();
                    let handle_post = handle.clone();
                    let timer_post = Arc::clone(&eval_timer);
                    atris_http.set(
                        "post",
                        Function::new(
                            ctx.clone(),
                            move |ctx: Ctx<'_>,
                                  url: String,
                                  body: String,
                                  content_type: Opt<String>,
                                  headers_json: Opt<String>|
                                  -> rquickjs::Result<String> {
                                let ct = content_type
                                    .0
                                    .filter(|s| !s.trim().is_empty())
                                    .unwrap_or_else(|| "application/json".to_string());
                                let hdrs = parse_headers(headers_json.0.as_deref());
                                run_http_io(
                                    &handle_post,
                                    &timer_post,
                                    http_post.post_text(&url, &body, &ct, &hdrs),
                                )
                                .map_err(|e| {
                                    Exception::throw_message(
                                        &ctx,
                                        &format!("atrisHttp.post failed: {e}"),
                                    )
                                })
                            },
                        )?,
                    )?;

                    let http_get_resp = http.clone();
                    let handle_get_resp = handle.clone();
                    let timer_get_resp = Arc::clone(&eval_timer);
                    atris_http.set(
                        "getResponse",
                        Function::new(
                            ctx.clone(),
                            move |ctx: Ctx<'_>,
                                  url: String,
                                  headers_json: Opt<String>|
                                  -> rquickjs::Result<String> {
                                let hdrs = parse_headers(headers_json.0.as_deref());
                                let data = run_http_io(
                                    &handle_get_resp,
                                    &timer_get_resp,
                                    http_get_resp.get_response(&url, &hdrs),
                                )
                                .map_err(|e| {
                                    Exception::throw_message(
                                        &ctx,
                                        &format!("atrisHttp.getResponse failed: {e}"),
                                    )
                                })?;
                                serde_json::to_string(&data).map_err(|e| {
                                    Exception::throw_message(
                                        &ctx,
                                        &format!("atrisHttp.getResponse serialize failed: {e}"),
                                    )
                                })
                            },
                        )?,
                    )?;

                    let http_post_resp = http.clone();
                    let handle_post_resp = handle.clone();
                    let timer_post_resp = Arc::clone(&eval_timer);
                    atris_http.set(
                        "postResponse",
                        Function::new(
                            ctx.clone(),
                            move |ctx: Ctx<'_>,
                                  url: String,
                                  body: String,
                                  content_type: Opt<String>,
                                  headers_json: Opt<String>|
                                  -> rquickjs::Result<String> {
                                let ct = content_type
                                    .0
                                    .filter(|s| !s.trim().is_empty())
                                    .unwrap_or_else(|| "application/json".to_string());
                                let hdrs = parse_headers(headers_json.0.as_deref());
                                let data = run_http_io(
                                    &handle_post_resp,
                                    &timer_post_resp,
                                    http_post_resp.post_response(&url, &body, &ct, &hdrs),
                                )
                                .map_err(|e| {
                                    Exception::throw_message(
                                        &ctx,
                                        &format!("atrisHttp.postResponse failed: {e}"),
                                    )
                                })?;
                                serde_json::to_string(&data).map_err(|e| {
                                    Exception::throw_message(
                                        &ctx,
                                        &format!("atrisHttp.postResponse serialize failed: {e}"),
                                    )
                                })
                            },
                        )?,
                    )?;

                    ctx.globals().set("atrisHttp", atris_http)?;
                    ctx.eval::<(), _>(HTTP_SHIM)?;
                    ctx.eval::<(), _>(script.as_str())?;
                    Ok(())
                });
                if let Ok(mut guard) = eval_timer.lock() {
                    guard.finish();
                }

                let init_err = init_ok.err().map(|e| format!("QuickJS init error: {e}"));

                while let Ok(cmd) = rx.recv() {
                    match cmd {
                        JsCommand::Eval { expression, reply } => {
                            if let Some(ref err_msg) = init_err {
                                let _ = reply.send(Err(SourceError::Plugin(err_msg.clone())));
                                continue;
                            }
                            if let Ok(mut guard) = eval_timer.lock() {
                                guard.start();
                            }
                            let res = ctx.with(|ctx| {
                                ctx.eval::<String, _>(expression.as_str()).map_err(|e| {
                                    let detail = if matches!(e, rquickjs::Error::Exception) {
                                        let caught = ctx.catch();
                                        caught
                                            .as_exception()
                                            .and_then(|ex| ex.message())
                                            .unwrap_or_else(|| format!("{e}"))
                                    } else {
                                        format!("{e}")
                                    };
                                    SourceError::Plugin(format!("QuickJS eval error: {detail}"))
                                })
                            });
                            if let Ok(mut guard) = eval_timer.lock() {
                                guard.finish();
                            }
                            let _ = reply.send(res);
                        }
                        JsCommand::Shutdown => break,
                    }
                }
            })
            .expect("failed to spawn QuickJS worker thread");

        Self {
            manifest,
            browse_presets,
            tx,
        }
    }

    fn extract_manifest_dto(script: &str) -> Option<JsManifestDto> {
        let obj_literal = extract_balanced_manifest_object(script)?;
        if let Ok(rt) = Runtime::new() {
            rt.set_memory_limit(4 * 1024 * 1024);
            if let Ok(ctx) = Context::full(&rt) {
                let expr = format!("JSON.stringify(({obj_literal}))");
                if let Ok(Ok(json_str)) =
                    ctx.with(|c| c.eval::<String, _>(expr.as_str()))
                        .map(|s| serde_json::from_str::<JsManifestDto>(&s))
                {
                    return Some(json_str);
                }
            }
        }
        let key_re = Regex::new(r"(?m)(^|[{,])\s*(\w+)\s*:").ok()?;
        let json_like = key_re
            .replace_all(&obj_literal, r#"$1"$2":"#)
            .replace('\'', "\"");
        serde_json::from_str::<JsManifestDto>(&json_like).ok()
    }

    pub fn extract_browse_presets(script: &str) -> Vec<BrowsePreset> {
        Self::extract_manifest_dto(script)
            .map(|dto| dto.browse_presets)
            .unwrap_or_default()
    }

    async fn eval_string(&self, expression: String) -> Result<String, SourceError> {
        let (reply_tx, reply_rx) = oneshot::channel();
        self.tx
            .send(JsCommand::Eval {
                expression,
                reply: reply_tx,
            })
            .map_err(|_| SourceError::Plugin("QuickJS worker thread terminated".to_string()))?;
        reply_rx
            .await
            .map_err(|_| SourceError::Plugin("QuickJS reply channel dropped".to_string()))?
    }

    pub fn extract_manifest(script: &str, fallback_url: &str) -> ProviderManifest {
        if let Some(parsed) = Self::extract_manifest_dto(script) {
            if let Some(id) = parsed.id.filter(|s| !s.trim().is_empty()) {
                let supported_types: Vec<MediaType> = parsed
                    .supported_types
                    .iter()
                    .filter_map(|t| match t.to_uppercase().as_str() {
                        "MOVIE" => Some(MediaType::MOVIE),
                        "TV" => Some(MediaType::TV),
                        "ANIME" => Some(MediaType::ANIME),
                        "LIVE" => Some(MediaType::LIVE),
                        _ => None,
                    })
                    .collect();
                return ProviderManifest {
                    name: parsed.name.unwrap_or_else(|| id.clone()),
                    id,
                    version: parsed.version,
                    base_url: if parsed.base_url.trim().is_empty() {
                        fallback_url.to_string()
                    } else {
                        parsed.base_url
                    },
                    supported_types: if supported_types.is_empty() {
                        vec![MediaType::MOVIE, MediaType::TV]
                    } else {
                        supported_types
                    },
                    languages: if parsed.languages.is_empty() {
                        vec!["en".to_string()]
                    } else {
                        parsed.languages
                    },
                };
            }
        }

        let fallback_id = fallback_url
            .rsplit('/')
            .next()
            .unwrap_or("")
            .split('?')
            .next()
            .unwrap_or("")
            .strip_suffix(".js")
            .unwrap_or("")
            .trim();
        let id = if fallback_id.is_empty() {
            "js_plugin".to_string()
        } else {
            fallback_id.to_string()
        };

        ProviderManifest {
            id: id.clone(),
            name: id,
            version: "1.0.0".to_string(),
            base_url: fallback_url.to_string(),
            supported_types: vec![MediaType::MOVIE, MediaType::TV],
            languages: vec!["en".to_string()],
        }
    }
}

impl Drop for JsPluginProvider {
    fn drop(&mut self) {
        let _ = self.tx.send(JsCommand::Shutdown);
    }
}

#[async_trait]
impl MediaProvider for JsPluginProvider {
    fn manifest(&self) -> &ProviderManifest {
        &self.manifest
    }

    fn get_browse_presets(&self, media_type: MediaType) -> Vec<BrowsePreset> {
        self.browse_presets
            .iter()
            .filter(|p| p.media_types.is_empty() || p.media_types.contains(&media_type))
            .cloned()
            .collect()
    }

    async fn get_home(&self) -> Result<Vec<HomeSection>, SourceError> {
        let raw = self
            .eval_string("(function(){ var r = getHome(); return typeof r === 'string' ? r : JSON.stringify(r); })()".to_string())
            .await?;
        Ok(serde_json::from_str(&raw)?)
    }

    async fn browse(
        &self,
        media_type: MediaType,
        page: u32,
    ) -> Result<PagedResult<MediaCard>, SourceError> {
        self.browse_filtered(media_type, page, None).await
    }

    async fn browse_filtered(
        &self,
        media_type: MediaType,
        page: u32,
        filter: Option<BrowseFilter>,
    ) -> Result<PagedResult<MediaCard>, SourceError> {
        let type_arg = serde_json::to_string(&media_type)?;
        let filter_arg = match filter {
            Some(ref f) => serde_json::to_string(&serde_json::to_string(f)?)?,
            None => "null".to_string(),
        };
        let raw = self
            .eval_string(format!(
                "(function(){{ var r = browse({type_arg}, {page}, {filter_arg}); return typeof r === 'string' ? r : JSON.stringify(r); }})()"
            ))
            .await?;
        Ok(serde_json::from_str(&raw)?)
    }

    async fn search(&self, query: &str, page: u32) -> Result<PagedResult<MediaCard>, SourceError> {
        let q_arg = serde_json::to_string(query)?;
        let raw = self
            .eval_string(format!(
                "(function(){{ var r = search({q_arg}, {page}); return typeof r === 'string' ? r : JSON.stringify(r); }})()"
            ))
            .await?;
        Ok(serde_json::from_str(&raw)?)
    }

    async fn get_details(
        &self,
        id: &str,
        media_type: MediaType,
    ) -> Result<MediaDetails, SourceError> {
        let id_arg = serde_json::to_string(id)?;
        let type_arg = serde_json::to_string(&media_type)?;
        let raw = self
            .eval_string(format!(
                "(function(){{ var r = getDetails({id_arg}, {type_arg}); return typeof r === 'string' ? r : JSON.stringify(r); }})()"
            ))
            .await?;
        Ok(serde_json::from_str(&raw)?)
    }

    async fn get_episodes(&self, id: &str, season: i32) -> Result<Vec<Episode>, SourceError> {
        let id_arg = serde_json::to_string(id)?;
        let raw = self
            .eval_string(format!(
                "(function(){{ var r = getEpisodes({id_arg}, {season}); return typeof r === 'string' ? r : JSON.stringify(r); }})()"
            ))
            .await?;
        Ok(serde_json::from_str(&raw)?)
    }

    async fn get_streams(
        &self,
        media_id: &str,
        media_type: MediaType,
        season: Option<i32>,
        episode: Option<i32>,
    ) -> Result<StreamResult, SourceError> {
        let id_arg = serde_json::to_string(media_id)?;
        let type_arg = serde_json::to_string(&media_type)?;
        let s_arg = season
            .map(|s| s.to_string())
            .unwrap_or_else(|| "null".to_string());
        let e_arg = episode
            .map(|e| e.to_string())
            .unwrap_or_else(|| "null".to_string());
        let raw = self
            .eval_string(format!(
                "(function(){{ var r = getStreams({id_arg}, {type_arg}, {s_arg}, {e_arg}); return typeof r === 'string' ? r : JSON.stringify(r); }})()"
            ))
            .await?;
        Ok(serde_json::from_str(&raw)?)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct JsManifestDto {
    id: Option<String>,
    name: Option<String>,
    #[serde(default = "default_version")]
    version: String,
    #[serde(default)]
    base_url: String,
    #[serde(default = "default_types")]
    supported_types: Vec<String>,
    #[serde(default = "default_langs")]
    languages: Vec<String>,
    #[serde(default)]
    browse_presets: Vec<BrowsePreset>,
}

fn default_version() -> String {
    "1.0.0".to_string()
}
fn default_types() -> Vec<String> {
    vec!["MOVIE".to_string(), "TV".to_string()]
}
fn default_langs() -> Vec<String> {
    vec!["en".to_string()]
}

fn extract_balanced_manifest_object(script: &str) -> Option<String> {
    let re = Regex::new(r"(?m)(?:var|let|const)\s+manifest\s*=\s*\{").ok()?;
    let m = re.find(script)?;
    let start = m.end() - 1;
    let bytes = script.as_bytes();
    let mut depth = 0usize;
    let mut i = start;
    let mut quote: Option<u8> = None;
    let mut escaped = false;
    while i < bytes.len() {
        let b = bytes[i];
        if let Some(q) = quote {
            if escaped {
                escaped = false;
            } else if b == b'\\' {
                escaped = true;
            } else if b == q {
                quote = None;
            }
            i += 1;
            continue;
        }
        if b == b'/' && i + 1 < bytes.len() {
            if bytes[i + 1] == b'/' {
                while i < bytes.len() && bytes[i] != b'\n' {
                    i += 1;
                }
                continue;
            } else if bytes[i + 1] == b'*' {
                i += 2;
                while i + 1 < bytes.len() && !(bytes[i] == b'*' && bytes[i + 1] == b'/') {
                    i += 1;
                }
                i += 2;
                continue;
            }
        }
        match b {
            b'"' | b'\'' | b'`' => quote = Some(b),
            b'{' => depth += 1,
            b'}' => {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    return Some(script[start..=i].to_string());
                }
            }
            _ => {}
        }
        i += 1;
    }
    None
}

fn parse_headers(headers_json: Option<&str>) -> HashMap<String, String> {
    let Some(raw) = headers_json.filter(|s| !s.trim().is_empty()) else {
        return HashMap::new();
    };
    let Ok(Value::Object(map)) = serde_json::from_str::<Value>(raw) else {
        return HashMap::new();
    };
    map.into_iter()
        .filter_map(|(k, v)| v.as_str().map(|s| (k, s.to_string())))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use atris_core::StreamFormat;

    const SAMPLE_JS: &str =
        include_str!("../../../../../docs/source-templates/sample-js-plugin.js");

    #[tokio::test]
    async fn executes_sample_js_plugin_end_to_end() {
        let manifest = JsPluginProvider::extract_manifest(SAMPLE_JS, "https://example.com/plugin.js");
        assert_eq!(manifest.id, "example-js-source");
        assert_eq!(manifest.name, "Example JS Provider");
        assert_eq!(
            manifest.supported_types,
            vec![MediaType::MOVIE, MediaType::TV, MediaType::ANIME]
        );

        let provider = JsPluginProvider::new(manifest, SAMPLE_JS.to_string(), HttpClient::new());

        let home = provider.get_home().await.unwrap();
        assert_eq!(home.len(), 1);
        assert_eq!(home[0].title, "Trending");
        assert_eq!(home[0].items[0].id, "sample-movie-1");

        let browse = provider.browse(MediaType::MOVIE, 2).await.unwrap();
        assert_eq!(browse.page, 2);
        assert!(!browse.has_next_page);

        let details = provider
            .get_details("sample-movie-1", MediaType::MOVIE)
            .await
            .unwrap();
        assert_eq!(details.title, "Sample Movie");
        assert_eq!(details.genres, vec!["Action", "Sci-Fi"]);

        let streams = provider
            .get_streams("sample-movie-1", MediaType::MOVIE, None, None)
            .await
            .unwrap();
        assert_eq!(streams.streams.len(), 1);
        assert_eq!(streams.streams[0].format, StreamFormat::HLS);
        assert_eq!(
            streams.streams[0].headers.get("Referer").map(String::as_str),
            Some("https://example.com/")
        );
    }

    #[tokio::test]
    async fn js_plugin_get_details_parses_browser_playback_url() {
        let script = r#"
            var manifest = { id: "browser-test", name: "Browser Test", version: "1.0.0", baseUrl: "https://example.com" };
            function getDetails(id, type) {
                return {
                    id: id,
                    sourceId: "browser-test",
                    title: "Web Movie",
                    type: type,
                    browserPlaybackUrl: "https://example.com/player/" + id
                };
            }
        "#;
        let manifest = JsPluginProvider::extract_manifest(script, "https://example.com/browser.js");
        let provider = JsPluginProvider::new(manifest, script.to_string(), HttpClient::new());
        let details = provider.get_details("abc", MediaType::MOVIE).await.unwrap();
        assert_eq!(
            details.browser_playback_url.as_deref(),
            Some("https://example.com/player/abc")
        );
    }

    #[tokio::test]
    async fn js_plugin_base64_polyfills_and_stream_defaults_with_headers() {
        use atris_core::SubtitleFormat;
        let script = r#"
            var manifest = { id: "b64-test", name: "B64 Test", version: "1.0.0", baseUrl: "https://example.com" };
            function getStreams(mediaId, type, season, episode) {
                var encoded = btoa("hello-world?a=1&b=2");
                var decoded = atob(encoded);
                var decodedStd = atob("aGVsbG8td29ybGQ/YT0xJmI9Mg==");
                return {
                    streams: [
                        {
                            url: "https://cdn.example.com/" + decoded + "/" + decodedStd + ".m3u8",
                            headers: {
                                Referer: "https://embed.example.com/",
                                Origin: "https://embed.example.com"
                            }
                        }
                    ],
                    subtitles: [
                        {
                            url: "https://cdn.example.com/sub.vtt",
                            fallbackUrls: ["https://mirror1.example.com/sub.vtt"]
                        },
                        {
                            url: "https://cdn.example.com/sub2.vtt",
                            fallback_urls: ["https://mirror2.example.com/sub2.vtt"]
                        }
                    ]
                };
            }
        "#;
        let manifest = JsPluginProvider::extract_manifest(script, "https://example.com/b64.js");
        let provider = JsPluginProvider::new(manifest, script.to_string(), HttpClient::new());
        let res = provider
            .get_streams("m1", MediaType::MOVIE, None, None)
            .await
            .unwrap();

        assert_eq!(res.streams.len(), 1);
        let s = &res.streams[0];
        assert_eq!(
            s.url,
            "https://cdn.example.com/hello-world?a=1&b=2/hello-world?a=1&b=2.m3u8"
        );
        assert_eq!(s.quality, "Auto");
        assert_eq!(s.format, StreamFormat::HLS);
        assert_eq!(s.server_name, "Default");
        assert_eq!(
            s.headers.get("Referer").map(String::as_str),
            Some("https://embed.example.com/")
        );
        assert_eq!(
            s.headers.get("Origin").map(String::as_str),
            Some("https://embed.example.com")
        );

        assert_eq!(res.subtitles.len(), 2);
        let sub = &res.subtitles[0];
        assert_eq!(sub.url, "https://cdn.example.com/sub.vtt");
        assert_eq!(sub.format, SubtitleFormat::VTT);
        assert_eq!(sub.language, "und");
        assert_eq!(sub.label, "Subtitle");
        assert_eq!(
            sub.fallback_urls,
            vec!["https://mirror1.example.com/sub.vtt"]
        );
        assert_eq!(
            res.subtitles[1].fallback_urls,
            vec!["https://mirror2.example.com/sub2.vtt"]
        );
    }

    #[tokio::test]
    async fn js_plugin_http_get_response_returns_status_set_cookie_and_body() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            if let Ok((mut stream, _)) = listener.accept().await {
                let mut buf = [0u8; 2048];
                let _ = stream.read(&mut buf).await;
                let body = r#"{"ok":true}"#;
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nSet-Cookie: sid=abc123; Path=/\r\nSet-Cookie: theme=dark; HttpOnly\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = stream.write_all(resp.as_bytes()).await;
                let _ = stream.flush().await;
                let _ = stream.shutdown().await;
            }
        });

        let script = format!(
            r#"
            var manifest = {{ id: "resp-test", name: "Resp Test", version: "1.0.0", baseUrl: "http://{addr}" }};
            function getDetails(id, type) {{
                var res = httpGetResponse("http://{addr}/auth");
                return {{
                    id: String(res.status),
                    sourceId: "resp-test",
                    title: res.body,
                    type: type,
                    description: res.headers["set-cookie"] || ""
                }};
            }}
            "#
        );

        let manifest = JsPluginProvider::extract_manifest(&script, "https://example.com/resp.js");
        let provider = JsPluginProvider::new(manifest, script, HttpClient::new());
        let details = provider.get_details("1", MediaType::MOVIE).await.unwrap();
        let _ = server.await;

        assert_eq!(details.id, "200");
        assert_eq!(details.title, r#"{"ok":true}"#);
        assert_eq!(
            details.description.as_deref(),
            Some("sid=abc123; Path=/\ntheme=dark; HttpOnly")
        );
    }
}
