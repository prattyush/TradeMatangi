mod video;
mod youtube;
mod youtube_upload;
mod youtube_visibility;

use futures_util::StreamExt;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::process::Command;
use std::sync::{Arc, Mutex, OnceLock};
use std::{
    fs,
    path::PathBuf,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{Emitter, Manager, WebviewUrl, WebviewWindowBuilder};
use tokio::task::AbortHandle;
use tokio::sync::Notify;

const CREDENTIAL_SERVICE: &str = "in.trade-matangi.desktop-charts";
const CREDENTIAL_ACCOUNT: &str = "desktop-session";
// An explicit target avoids a derived Windows Credential Manager name that
// can be unavailable to an installed NSIS application after sign-in.
const CREDENTIAL_TARGET: &str = "TradeMatangi.Desktop.Session";
const GOOGLE_REDIRECT_PORT: u16 = 8765;

/// A small, token-free diagnostic trail for installed Windows builds.  It is
/// intentionally kept outside the keyring and never includes credentials,
/// URLs, request bodies, or server responses.
fn diagnostic_log(message: &str) {
    let Some(local_app_data) = std::env::var_os("LOCALAPPDATA") else {
        return;
    };
    let directory = PathBuf::from(local_app_data)
        .join("Trade Matangi Charts")
        .join("logs");
    if fs::create_dir_all(&directory).is_err() {
        return;
    }
    let seconds = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_secs())
        .unwrap_or(0);
    use std::io::Write;
    if let Ok(mut file) = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(directory.join("desktop.log"))
    {
        let _ = writeln!(file, "{seconds} {message}");
    }
}

/// Persist a compact, structured renderer/stream trace for diagnosing WebView
/// failures. Market OHLC values are intentionally retained; credentials and
/// HTTP request metadata must never be supplied to this function.
fn live_diagnostic(kind: &str, payload: &serde_json::Value) {
    let Some(local_app_data) = std::env::var_os("LOCALAPPDATA") else {
        return;
    };
    let directory = PathBuf::from(local_app_data)
        .join("Trade Matangi Charts")
        .join("logs");
    if fs::create_dir_all(&directory).is_err() {
        return;
    }
    let path = directory.join("desktop-live.ndjson");
    const MAX_JOURNAL_BYTES: u64 = 16 * 1024 * 1024;
    if fs::metadata(&path).map(|meta| meta.len() > MAX_JOURNAL_BYTES).unwrap_or(false) {
        let previous = directory.join("desktop-live.previous.ndjson");
        let _ = fs::remove_file(&previous);
        let _ = fs::rename(&path, previous);
    }
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_millis())
        .unwrap_or(0);
    let entry = serde_json::json!({ "timestamp_ms": timestamp, "kind": kind, "payload": payload });
    if let Ok(mut file) = fs::OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(file, "{}", entry);
    }
}

#[derive(Clone, Serialize, Deserialize)]
pub struct TokenBundle {
    pub access_token: String,
    pub refresh_token: String,
    pub expires_in: u64,
}

const TOKEN_REFRESH_SKEW: Duration = Duration::from_secs(60);
const CONNECTION_CHECK_INTERVAL: Duration = Duration::from_secs(15);
const CONNECTION_STATE_EVENT: &str = "desktop-connection-state";

#[derive(Clone, Serialize)]
struct ConnectionSnapshot {
    connection: String,
    revision: u64,
}

#[derive(Serialize)]
pub struct QueuedMutation {
    id: i64,
    kind: String,
    payload: String,
}

#[derive(Clone, Serialize)]
pub struct HostSnapshot {
    last_event_id: u64,
    latest_payload: String,
    connection: String,
}

#[derive(Clone, Serialize)]
pub struct DesktopStreamSnapshot {
    key: String,
    last_event_id: u64,
    latest_payload: serde_json::Value,
    connection: String,
    events_dropped: bool,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct DesktopLiveTick {
    timestamp: i64,
    open: f64,
    high: f64,
    low: f64,
    close: f64,
    volume: Option<f64>,
}

fn credentials() -> Result<keyring::Entry, String> {
    keyring::Entry::new_with_target(CREDENTIAL_TARGET, CREDENTIAL_SERVICE, CREDENTIAL_ACCOUNT)
        .map_err(|error| error.to_string())
}

/// Preserve sign-in on upgrade from releases using keyring's derived target.
fn legacy_credentials() -> Result<keyring::Entry, String> {
    keyring::Entry::new(CREDENTIAL_SERVICE, CREDENTIAL_ACCOUNT).map_err(|error| error.to_string())
}

fn tokens_from(entry: keyring::Entry) -> Result<TokenBundle, keyring::Error> {
    let raw = entry.get_password()?;
    serde_json::from_str(&raw)
        .map_err(|error| keyring::Error::BadEncoding(error.to_string().into_bytes()))
}

fn stored_tokens() -> Result<TokenBundle, String> {
    match tokens_from(credentials()?) {
        Ok(tokens) => {
            diagnostic_log("credential read: explicit target");
            Ok(tokens)
        }
        Err(keyring::Error::NoEntry) => {
            diagnostic_log("credential read: explicit target absent; trying legacy target");
            tokens_from(legacy_credentials()?).map_err(|error| {
                diagnostic_log(&format!("credential read: legacy target failed: {error}"));
                error.to_string()
            })
        }
        Err(error) => {
            diagnostic_log(&format!("credential read: explicit target failed: {error}"));
            Err(error.to_string())
        }
    }
}

async fn authenticate(base_url: &str, email: &str, password: &str) -> Result<TokenBundle, String> {
    let response = reqwest::Client::new()
        .post(format!("{}/api/auth/desktop/token", base_url.trim_end_matches('/')))
        .json(&serde_json::json!({ "email": email, "password": password, "device_name": "Trade Matangi Desktop" }))
        .send().await.map_err(|error| error.to_string())?;
    if !response.status().is_success() {
        return Err("Login failed: check your email and password".into());
    }
    response
        .json::<TokenBundle>()
        .await
        .map_err(|error| error.to_string())
}

async fn authenticate_google(
    base_url: &str,
    id_token: &str,
    account_name: Option<String>,
) -> Result<TokenBundle, String> {
    let response = reqwest::Client::new()
        .post(format!(
            "{}/api/auth/desktop/google-token",
            base_url.trim_end_matches('/')
        ))
        .json(&serde_json::json!({ "id_token": id_token, "account_name": account_name, "device_name": "Trade Matangi Desktop" }))
        .send()
        .await
        .map_err(|error| error.to_string())?;
    if !response.status().is_success() {
        let status = response.status();
        let detail = response
            .json::<serde_json::Value>()
            .await
            .ok()
            .and_then(|value| value.get("detail").and_then(|detail| detail.as_str()).map(str::to_string))
            .unwrap_or_else(|| format!("Google login failed ({status})"));
        return Err(detail);
    }
    response
        .json::<TokenBundle>()
        .await
        .map_err(|error| error.to_string())
}

async fn refresh_desktop_tokens(base_url: &str, refresh_token: &str) -> Result<TokenBundle, String> {
    let response = reqwest::Client::new()
        .post(format!("{}/api/auth/desktop/refresh", base_url.trim_end_matches('/')))
        .json(&serde_json::json!({ "refresh_token": refresh_token }))
        .send()
        .await
        .map_err(|error| error.to_string())?;
    if !response.status().is_success() {
        return Err(format!("Desktop session refresh failed ({})", response.status()));
    }
    response.json::<TokenBundle>().await.map_err(|error| error.to_string())
}

fn random_url_token() -> Result<String, String> {
    let mut bytes = [0_u8; 32];
    getrandom::fill(&mut bytes).map_err(|error| error.to_string())?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

fn percent_encode(value: &str) -> String {
    value.bytes().fold(String::new(), |mut output, byte| {
        if byte.is_ascii_alphanumeric() || b"-._~".contains(&byte) {
            output.push(byte as char);
        } else {
            output.push_str(&format!("%{byte:02X}"));
        }
        output
    })
}

fn percent_decode(value: &str) -> Result<String, String> {
    let bytes = value.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            if index + 2 >= bytes.len() {
                return Err("Malformed OAuth callback".into());
            }
            let hex = std::str::from_utf8(&bytes[index + 1..index + 3])
                .map_err(|_| "Malformed OAuth callback".to_string())?;
            decoded.push(u8::from_str_radix(hex, 16).map_err(|_| "Malformed OAuth callback".to_string())?);
            index += 3;
        } else if bytes[index] == b'+' {
            decoded.push(b' ');
            index += 1;
        } else {
            decoded.push(bytes[index]);
            index += 1;
        }
    }
    String::from_utf8(decoded).map_err(|_| "Malformed OAuth callback".into())
}

fn google_authorize_url(client_id: &str, redirect_uri: &str, challenge: &str, state: &str) -> String {
    format!(
        "https://accounts.google.com/o/oauth2/v2/auth?client_id={}&redirect_uri={}&response_type=code&scope=openid%20email%20profile&code_challenge={}&code_challenge_method=S256&state={}",
        percent_encode(client_id),
        percent_encode(redirect_uri),
        percent_encode(challenge),
        percent_encode(state),
    )
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct DesktopGoogleConfig {
    client_id: String,
    client_secret: Option<String>,
}

fn google_token_form<'a>(
    client_id: &'a str,
    client_secret: Option<&'a str>,
    code: &'a str,
    verifier: &'a str,
    redirect_uri: &'a str,
) -> Vec<(&'static str, &'a str)> {
    let mut form = vec![
        ("client_id", client_id),
        ("code", code),
        ("code_verifier", verifier),
        ("grant_type", "authorization_code"),
        ("redirect_uri", redirect_uri),
    ];
    if let Some(client_secret) = client_secret.filter(|value| !value.is_empty()) {
        form.push(("client_secret", client_secret));
    }
    form
}

fn google_token_error(status: reqwest::StatusCode, body: &str) -> String {
    let detail = serde_json::from_str::<serde_json::Value>(body)
        .ok()
        .and_then(|value| {
            let error = value.get("error").and_then(|value| value.as_str()).unwrap_or("");
            let description = value
                .get("error_description")
                .and_then(|value| value.as_str())
                .unwrap_or("");
            match (error.is_empty(), description.is_empty()) {
                (false, false) => Some(format!("{error} - {description}")),
                (false, true) => Some(error.to_string()),
                (true, false) => Some(description.to_string()),
                (true, true) => None,
            }
        })
        .or_else(|| {
            let trimmed = body.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.chars().take(300).collect())
            }
        })
        .unwrap_or_else(|| status.to_string());
    format!("Google token exchange failed: {detail}")
}

#[cfg(target_os = "windows")]
fn windows_url_launcher(url: &str) -> (&'static str, Vec<&str>) {
    ("rundll32.exe", vec!["url.dll,FileProtocolHandler", url])
}

fn open_external_url(url: &str) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let (program, args) = windows_url_launcher(url);
        let first_error = Command::new(program)
            .creation_flags(0x08000000)
            .args(&args)
            .spawn()
            .map(|_| ())
            .map_err(|error| error.to_string());
        if let Err(error) = first_error {
            Command::new("explorer.exe")
                .creation_flags(0x08000000)
                .arg(url)
                .spawn()
                .map_err(|fallback_error| {
                    format!(
                        "Could not open the system browser: {error}; fallback failed: {fallback_error}"
                    )
                })?;
        }
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(url)
            .spawn()
            .map_err(|error| format!("Could not open the system browser: {error}"))?;
    }
    #[cfg(target_os = "linux")]
    {
        Command::new("xdg-open")
            .arg(url)
            .spawn()
            .map_err(|error| format!("Could not open the system browser: {error}"))?;
    }
    Ok(())
}

fn authorize_google_in_browser(config: DesktopGoogleConfig) -> Result<String, String> {
    let listener = TcpListener::bind(("127.0.0.1", GOOGLE_REDIRECT_PORT))
        .map_err(|error| format!("Could not start the local Google sign-in callback: {error}"))?;
    listener
        .set_nonblocking(false)
        .map_err(|error| error.to_string())?;
    let redirect_uri = format!("http://127.0.0.1:{GOOGLE_REDIRECT_PORT}/oauth/callback");
    let verifier = random_url_token()?;
    let state = random_url_token()?;
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let authorize_url = google_authorize_url(&config.client_id, &redirect_uri, &challenge, &state);
    open_external_url(&authorize_url)?;

    let (mut stream, _) = listener
        .accept()
        .map_err(|error| format!("Google sign-in callback failed: {error}"))?;
    stream
        .set_read_timeout(Some(std::time::Duration::from_secs(30)))
        .map_err(|error| error.to_string())?;
    let mut request = [0_u8; 8192];
    let bytes_read = stream
        .read(&mut request)
        .map_err(|error| format!("Could not read Google sign-in callback: {error}"))?;
    let request_line = std::str::from_utf8(&request[..bytes_read])
        .map_err(|_| "Google sign-in returned an invalid callback".to_string())?
        .lines()
        .next()
        .ok_or_else(|| "Google sign-in returned an empty callback".to_string())?;
    let path = request_line
        .strip_prefix("GET ")
        .and_then(|value| value.split_whitespace().next())
        .ok_or_else(|| "Google sign-in returned an invalid callback".to_string())?;
    let query = path.split_once('?').map(|(_, query)| query).unwrap_or("");
    let mut code = None;
    let mut returned_state = None;
    let mut error = None;
    for parameter in query.split('&') {
        let Some((key, value)) = parameter.split_once('=') else { continue };
        let value = percent_decode(value)?;
        match key {
            "code" => code = Some(value),
            "state" => returned_state = Some(value),
            "error" => error = Some(value),
            _ => {}
        }
    }
    let response = b"HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nConnection: close\r\n\r\n<h2>Trade Matangi sign-in complete</h2><p>You can close this browser tab and return to the desktop app.</p>";
    let _ = stream.write_all(response);
    if let Some(error) = error {
        return Err(format!("Google sign-in was cancelled: {error}"));
    }
    if returned_state.as_deref() != Some(state.as_str()) {
        return Err("Google sign-in state validation failed".into());
    }
    let code = code.ok_or_else(|| "Google sign-in did not return an authorization code".to_string())?;
    let form = google_token_form(
        &config.client_id,
        config.client_secret.as_deref(),
        &code,
        &verifier,
        &redirect_uri,
    );
    let response = reqwest::blocking::Client::new()
        .post("https://oauth2.googleapis.com/token")
        .form(&form)
        .send()
        .map_err(|error| error.to_string())?;
    let status = response.status();
    let body = response.text().map_err(|error| error.to_string())?;
    if !status.is_success() {
        return Err(google_token_error(status, &body));
    }
    let token = serde_json::from_str::<serde_json::Value>(&body).map_err(|error| error.to_string())?;
    token
        .get("id_token")
        .and_then(|value| value.as_str())
        .map(str::to_string)
        .ok_or_else(|| "Google token exchange did not return an ID token".into())
}

async fn desktop_google_config(base_url: &str) -> Result<DesktopGoogleConfig, String> {
    let response = reqwest::Client::new()
        .get(format!(
            "{}/api/auth/desktop/google-config",
            base_url.trim_end_matches('/')
        ))
        .send()
        .await
        .map_err(|error| error.to_string())?;
    if !response.status().is_success() {
        return Err(format!("Desktop Google sign-in is not configured ({})", response.status()));
    }
    let body = response
        .json::<serde_json::Value>()
        .await
        .map_err(|error| error.to_string())?;
    let client_id = body
        .get("client_id")
        .and_then(|value| value.as_str())
        .map(str::to_string)
        .ok_or_else(|| "Desktop Google sign-in returned no client ID".to_string())?;
    let client_secret = body
        .get("client_secret")
        .and_then(|value| value.as_str())
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    Ok(DesktopGoogleConfig {
        client_id,
        client_secret,
    })
}

/// Tokens stay in the Windows Credential Manager through the OS keyring.
/// The WebView can ask the host to perform a refresh but never reads refresh
/// credentials or writes them to a config/store file.
fn persist_desktop_tokens(tokens: &TokenBundle) -> Result<(), String> {
    let encoded = serde_json::to_string(&tokens).map_err(|error| error.to_string())?;
    let entry = credentials()?;
    diagnostic_log("credential write: starting");
    entry.set_password(&encoded).map_err(|error| {
        diagnostic_log(&format!("credential write: failed: {error}"));
        format!("Windows Credential Manager could not save the desktop session: {error}")
    })?;

    match credentials()?.get_password() {
        Ok(saved) if saved == encoded => {
            diagnostic_log("credential write verification: fresh read success")
        }
        Ok(_) => diagnostic_log("credential write verification: fresh read value mismatch"),
        Err(error) => diagnostic_log(&format!(
            "credential write verification: fresh read failed: {error}"
        )),
    }
    Ok(())
}

#[tauri::command]
fn save_desktop_tokens(tokens: TokenBundle, host: tauri::State<HostState>) -> Result<(), String> {
    persist_desktop_tokens(&tokens)?;
    host.set_tokens(tokens);
    Ok(())
}

#[tauri::command]
fn clear_desktop_tokens() -> Result<(), String> {
    for entry in [credentials()?, legacy_credentials()?] {
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => {}
            Err(error) => return Err(error.to_string()),
        }
    }
    Ok(())
}

#[tauri::command]
async fn desktop_login(
    app: tauri::AppHandle,
    base_url: String,
    email: String,
    password: String,
    host: tauri::State<'_, HostState>,
) -> Result<(), String> {
    let tokens = authenticate(&base_url, &email, &password).await?;
    persist_desktop_tokens(&tokens)?;
    host.set_tokens(tokens);
    host.transition_monitor(&app, "connected");
    Ok(())
}

#[tauri::command]
async fn desktop_google_login(
    app: tauri::AppHandle,
    base_url: String,
    account_name: Option<String>,
    host: tauri::State<'_, HostState>,
) -> Result<(), String> {
    let host = host.inner().clone();
    let id_token = host.take_pending_google_token().unwrap_or_else(|| String::new());
    let id_token = if id_token.is_empty() {
        let config = desktop_google_config(&base_url).await?;
        tauri::async_runtime::spawn_blocking(move || authorize_google_in_browser(config))
            .await
            .map_err(|error| format!("Google sign-in did not complete: {error}"))??
    } else {
        id_token
    };
    let tokens = match authenticate_google(&base_url, &id_token, account_name.clone()).await {
        Ok(tokens) => tokens,
        Err(error) if account_name.is_none() && error.contains("account_name") => {
            host.set_pending_google_token(id_token);
            return Err("account_name required".into());
        }
        Err(error) => return Err(error),
    };
    persist_desktop_tokens(&tokens)?;
    host.set_tokens(tokens);
    host.transition_monitor(&app, "connected");
    Ok(())
}

async fn probe_desktop_connection(base_url: &str, host: &HostState) -> (String, bool) {
    let token = match host.access_token(&base_url).await {
        Ok(token) => token,
        Err(_) => return ("authentication_required".into(), !host.has_tokens_in_memory()),
    };
    let client = match reqwest::Client::builder().timeout(Duration::from_secs(3)).build() {
        Ok(client) => client,
        Err(_) => return ("offline".into(), false),
    };
    let result = client
        .get(format!(
            "{}/api/desktop/v1/capabilities",
            base_url.trim_end_matches('/')
        ))
        .bearer_auth(token)
        .send()
        .await;
    let state = match result {
        Ok(response) if response.status().is_success() => "connected",
        Ok(response) if response.status().as_u16() == 401 => "authentication_required",
        Ok(response) => {
            diagnostic_log(&format!("desktop capability probe HTTP status={}", response.status().as_u16()));
            "offline"
        }
        Err(error) => {
            diagnostic_log(&format!(
                "desktop capability probe transport failure timeout={} connect={} request={}",
                error.is_timeout(), error.is_connect(), error.is_request(),
            ));
            "offline"
        }
    };
    (state.into(), state == "authentication_required")
}

#[tauri::command]
fn desktop_connection_monitor_start(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    base_url: String,
    host: tauri::State<'_, HostState>,
) -> Result<ConnectionSnapshot, String> {
    if window.label() != "main" { return Err("Only the main window can configure the connection monitor".into()); }
    let host = host.inner().clone();
    let (start, changed, changed_snapshot) = host.configure_monitor(base_url);
    if let Some(snapshot) = changed_snapshot { let _ = app.emit(CONNECTION_STATE_EVENT, snapshot); }
    if start {
        let monitor_host = host.clone();
        tauri::async_runtime::spawn(async move {
            let mut auth_suspended = false;
            let mut first_check = true;
            loop {
                if !first_check {
                    let changed = tokio::time::timeout(CONNECTION_CHECK_INTERVAL, monitor_host.2.notified()).await.is_ok();
                    if auth_suspended && !changed { continue; }
                }
                first_check = false;
                let (url, generation) = {
                    let state = monitor_host.0.lock().expect("host state lock");
                    (state.monitor_url.clone(), state.monitor_generation)
                };
                let Some(url) = url else { continue; };
                let (result, suspend) = probe_desktop_connection(&url, &monitor_host).await;
                auth_suspended = suspend;
                monitor_host.apply_probe_result(&app, generation, &result);
            }
        });
    } else if changed {
        host.2.notify_one();
    }
    Ok(host.connection_snapshot())
}

#[tauri::command]
fn desktop_connection_monitor_snapshot(host: tauri::State<HostState>) -> ConnectionSnapshot {
    host.connection_snapshot()
}

#[tauri::command]
async fn desktop_historical_page(
    base_url: String,
    symbol: String,
    trading_date: String,
    interval_minutes: u32,
    context_days: Option<u32>,
    granularity: Option<String>,
    host: tauri::State<'_, HostState>,
) -> Result<serde_json::Value, String> {
    let token = host.access_token(&base_url).await?;
    let mut query = vec![
        ("symbol", symbol),
        ("trading_date", trading_date),
        ("interval_minutes", interval_minutes.to_string()),
        ("context_days", context_days.unwrap_or(5).min(5).to_string()),
    ];
    if let Some(granularity) = minute_granularity(granularity) {
        query.push(("granularity", granularity));
    }
    let response = reqwest::Client::new()
        .get(format!(
            "{}/api/desktop/v1/historical/pages",
            base_url.trim_end_matches('/')
        ))
        .bearer_auth(token)
        .query(&query)
        .send()
        .await
        .map_err(|error| error.to_string())?;
    if !response.status().is_success() {
        return Err(format!("History request failed ({})", response.status()));
    }
    response
        .json::<serde_json::Value>()
        .await
        .map_err(|error| error.to_string())
}

async fn desktop_get(
    base_url: String,
    path: &str,
    query: Vec<(&str, String)>,
    host: tauri::State<'_, HostState>,
) -> Result<serde_json::Value, String> {
    let token = host.access_token(&base_url).await?;
    let response = reqwest::Client::new()
        .get(format!(
            "{}/api/desktop/v1/{}",
            base_url.trim_end_matches('/'),
            path
        ))
        .bearer_auth(token)
        .query(&query)
        .send()
        .await
        .map_err(|error| error.to_string())?;
    if !response.status().is_success() {
        return Err(format!("Desktop request failed ({})", response.status()));
    }
    response
        .json::<serde_json::Value>()
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn desktop_catalogue(
    base_url: String,
    host: tauri::State<'_, HostState>,
) -> Result<serde_json::Value, String> {
    desktop_get(base_url, "catalogue", vec![], host).await
}

#[tauri::command]
async fn desktop_option_metadata(
    base_url: String,
    symbol: String,
    as_of_date: String,
    purpose: Option<String>,
    host: tauri::State<'_, HostState>,
) -> Result<serde_json::Value, String> {
    desktop_get(
        base_url,
        "option-metadata",
        option_metadata_query(symbol, as_of_date, purpose),
        host,
    )
    .await
}

/// The query of `option-metadata`. `purpose=trading` (a session being set up) follows the user's "Next expiry on expiry days"
/// setting; anything else, and Browse, is left out so the server answers with the nearest expiry.
fn option_metadata_query(symbol: String, as_of_date: String, purpose: Option<String>) -> Vec<(&'static str, String)> {
    let mut query = vec![("symbol", symbol), ("as_of_date", as_of_date)];
    if purpose.as_deref() == Some("trading") {
        query.push(("purpose", "trading".to_string()));
    }
    query
}

#[tauri::command]
async fn desktop_option_historical_page(
    base_url: String,
    symbol: String,
    trading_date: String,
    expiry: String,
    strike: f64,
    right: String,
    interval_minutes: u32,
    granularity: Option<String>,
    host: tauri::State<'_, HostState>,
) -> Result<serde_json::Value, String> {
    let mut query = vec![
        ("symbol", symbol),
        ("trading_date", trading_date),
        ("expiry", expiry),
        ("strike", strike.to_string()),
        ("right", right),
        ("interval_minutes", interval_minutes.to_string()),
        ("context_days", "5".into()),
    ];
    if let Some(granularity) = minute_granularity(granularity) {
        query.push(("granularity", granularity));
    }
    desktop_get(base_url, "options/historical/pages", query, host).await
}

/// Browse asks for minute-level candles (`granularity=minute`); nothing else is ever forwarded to the server.
fn minute_granularity(value: Option<String>) -> Option<String> {
    value.filter(|value| value == "minute")
}

#[tauri::command]
async fn open_screen_window(app: tauri::AppHandle, window: tauri::WebviewWindow,
    host: tauri::State<'_, HostState>, screen_id: String, handoff_token: String) -> Result<(), String> {
    if window.label() != "main" { return Err("Only the main window can pop out screens".into()); }
    let host = host.inner().clone();
    let label = format!("screen:{screen_id}");
    if let Some(window) = app.get_webview_window(&label) {
        window.set_focus().map_err(|error| error.to_string())?;
        return Ok(());
    }
    if !screen_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err("Invalid screen id".into());
    }
    if handoff_token.is_empty() || !handoff_token.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err("Invalid handoff token".into());
    }
    let geometry_path = screen_geometry_path(&app, &screen_id)?;
    host.0.lock().map_err(|e| e.to_string())?.screen_windows.insert(screen_id.clone(), ScreenWindowState { token: handoff_token.clone(), ready: false });
    diagnostic_log(&format!("screen opening id={screen_id} token={handoff_token}"));
    // Arm the deadline before WebView creation, which can itself be delayed.
    let timeout_host = host.clone();
    let timeout_app = app.clone();
    let timeout_id = screen_id.clone();
    let timeout_token = handoff_token.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(15)).await;
        let pending = timeout_host.0.lock().ok().and_then(|s| s.screen_windows.get(&timeout_id).cloned())
            .map(|s| s.token == timeout_token && !s.ready).unwrap_or(false);
        if pending {
            timeout_host.release_screen(&timeout_id, &timeout_token);
            if let Some(child) = timeout_app.get_webview_window(&format!("screen:{timeout_id}")) { let _ = child.destroy(); }
            diagnostic_log(&format!("screen startup deadline id={timeout_id}"));
        }
    });
    let geometry = fs::read(&geometry_path).ok()
        .and_then(|bytes| serde_json::from_slice::<ScreenGeometry>(&bytes).ok());
    let url = WebviewUrl::App(format!("index.html?screen_id={screen_id}&handoff_token={handoff_token}").into());
    let mut builder = WebviewWindowBuilder::new(&app, label, url)
        .title(format!("Trade Matangi - {screen_id}"))
        .inner_size(1280.0, 800.0)
        .min_inner_size(960.0, 640.0);
    if let Some(saved) = &geometry {
        let scale = saved.scale.max(0.1);
        builder = builder.inner_size((saved.width as f64 / scale).max(960.0), (saved.height as f64 / scale).max(640.0));
        let on_monitor = app.get_webview_window("main")
            .and_then(|main| main.available_monitors().ok())
            .map(|monitors| monitors.iter().any(|monitor| {
                let p = monitor.position(); let size = monitor.size();
                saved.x >= p.x && saved.y >= p.y && saved.x < p.x + size.width as i32 && saved.y < p.y + size.height as i32
            })).unwrap_or(false);
        if on_monitor { builder = builder.position(saved.x as f64 / scale, saved.y as f64 / scale); }
        builder = builder.maximized(saved.maximized);
    }
    let window = match builder.build() {
        Ok(window) => window,
        Err(error) => { host.release_screen(&screen_id, &handoff_token); return Err(error.to_string()); }
    };
    let observed = window.clone();
    let event_host = host.clone();
    let event_id = screen_id.clone();
    let event_token = handoff_token.clone();
    window.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed) { event_host.release_screen(&event_id, &event_token); }
        if matches!(event, tauri::WindowEvent::CloseRequested { .. }) {
            schedule_window_close(&observed, event_host.clone());
        }
        if matches!(event, tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_) | tauri::WindowEvent::CloseRequested { .. }) {
            if let (Ok(position), Ok(size), Ok(scale), Ok(maximized)) = (observed.outer_position(), observed.inner_size(), observed.scale_factor(), observed.is_maximized()) {
                // Preserve the normal bounds while maximized/minimized.
                if size.width == 0 || size.height == 0 { return; }
                let previous = fs::read(&geometry_path).ok().and_then(|bytes| serde_json::from_slice::<ScreenGeometry>(&bytes).ok());
                let saved = if maximized {
                    previous.map(|old| ScreenGeometry { maximized: true, ..old })
                } else {
                    Some(ScreenGeometry { x: position.x, y: position.y, width: size.width, height: size.height, scale, maximized })
                };
                if let Some(saved) = saved {
                    if let Ok(bytes) = serde_json::to_vec(&saved) { let _ = fs::write(&geometry_path, bytes); }
                }
            }
        }
    });
    for _ in 0..150 {
        tokio::time::sleep(Duration::from_millis(100)).await;
        let state = host.0.lock().map_err(|e| e.to_string())?.screen_windows.get(&screen_id).cloned();
        match state {
            Some(state) if state.token == handoff_token && state.ready => return Ok(()),
            Some(state) if state.token == handoff_token => {},
            _ => { let _ = window.destroy(); return Err("Screen handoff cancelled or startup timed out".into()); },
        }
    }
    host.release_screen(&screen_id, &handoff_token);
    let _ = window.destroy();
    diagnostic_log(&format!("screen handoff timeout id={screen_id}"));
    Err("Child window did not become ready; screen remains in the main window".into())
}

#[tauri::command]
fn ready_screen_window(window: tauri::WebviewWindow, host: tauri::State<HostState>, screen_id: String, handoff_token: String) -> Result<(), String> {
    if window.label() != format!("screen:{screen_id}") { return Err("Wrong screen window".into()); }
    host.acknowledge_screen(&screen_id, &handoff_token, window.label())?;
    diagnostic_log(&format!("screen ready id={screen_id} token={handoff_token}"));
    Ok(())
}

#[tauri::command]
fn cancel_screen_handoff(app: tauri::AppHandle, window: tauri::WebviewWindow, host: tauri::State<HostState>, screen_id: String, handoff_token: String) -> Result<(), String> {
    if window.label() != "main" { return Err("Only main can cancel handoff".into()); }
    let matches = host.0.lock().map_err(|e| e.to_string())?.screen_windows.get(&screen_id).map(|s| s.token == handoff_token && !s.ready).unwrap_or(false);
    if matches {
        host.release_screen(&screen_id, &handoff_token);
        if let Some(child) = app.get_webview_window(&format!("screen:{screen_id}")) { let _ = child.destroy(); }
    }
    Ok(())
}

fn schedule_window_close(window: &tauri::WebviewWindow, host: HostState) {
    let window = window.clone();
    let screen_id = window.label().strip_prefix("screen:").map(str::to_string);
    let close_token = screen_id.as_ref().and_then(|id| host.0.lock().ok()?.screen_windows.get(id).map(|s| s.token.clone()));
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(5)).await;
        if let Some(id) = screen_id {
            let current = host.0.lock().ok().and_then(|s| s.screen_windows.get(&id).map(|s| s.token.clone()));
            if current != close_token { return; }
        }
        diagnostic_log(&format!("window close deadline label={}", window.label()));
        host.stop_window_streams(window.label());
        let _ = window.destroy();
    });
}

#[derive(Serialize, Deserialize)]
struct ScreenGeometry { x: i32, y: i32, width: u32, height: u32, scale: f64, maximized: bool }

fn screen_geometry_path(app: &tauri::AppHandle, screen_id: &str) -> Result<PathBuf, String> {
    let directory = app.path().app_data_dir().map_err(|error| error.to_string())?.join("screen-windows");
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    Ok(directory.join(format!("{screen_id}.json")))
}

#[tauri::command]
fn finish_window_close(window: tauri::WebviewWindow, host: tauri::State<HostState>) -> Result<(), String> {
    host.stop_window_streams(window.label());
    window.destroy().map_err(|error| error.to_string())
}

#[tauri::command]
fn focus_main_window(app: tauri::AppHandle) -> Result<(), String> {
    let window = app.get_webview_window("main").ok_or("Main window is unavailable")?;
    window.set_focus().map_err(|error| error.to_string())
}

#[tauri::command]
fn list_screen_windows(host: tauri::State<HostState>) -> Vec<String> {
    host.0.lock().expect("host state lock").screen_windows.iter().filter(|(_, state)| state.ready).map(|(id, _)| id.clone()).collect()
}

#[tauri::command]
fn focus_screen_window(app: tauri::AppHandle, screen_id: String) -> Result<(), String> {
    let label = format!("screen:{screen_id}");
    let Some(window) = app.get_webview_window(&label) else {
        return Err("Screen window is not open".into());
    };
    window.set_focus().map_err(|error| error.to_string())
}

#[tauri::command]
async fn close_screen_window(app: tauri::AppHandle, screen_id: String) -> Result<(), String> {
    let label = format!("screen:{screen_id}");
    if let Some(window) = app.get_webview_window(&label) {
        window.close().map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[tauri::command]
async fn desktop_chart_settings(
    base_url: String,
    host: tauri::State<'_, HostState>,
) -> Result<serde_json::Value, String> {
    desktop_get(base_url, "chart-settings", vec![], host).await
}

#[tauri::command]
async fn save_desktop_chart_settings(
    base_url: String,
    settings: serde_json::Value,
    host: tauri::State<'_, HostState>,
) -> Result<serde_json::Value, String> {
    let token = host.access_token(&base_url).await?;
    let response = reqwest::Client::new()
        .put(format!(
            "{}/api/desktop/v1/chart-settings",
            base_url.trim_end_matches('/')
        ))
        .bearer_auth(token)
        .json(&serde_json::json!({"settings": settings}))
        .send()
        .await
        .map_err(|error| error.to_string())?;
    if !response.status().is_success() {
        return Err(format!("Settings request failed ({})", response.status()));
    }
    response
        .json::<serde_json::Value>()
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn desktop_replay_request(
    window: tauri::WebviewWindow,
    screen_id: Option<String>,
    base_url: String,
    path: String,
    method: String,
    body: serde_json::Value,
    host: tauri::State<'_, HostState>,
) -> Result<serde_json::Value, String> {
    if method != "GET" {
        if let Some(id) = &screen_id {
            if !host.owns_stream(window.label(), &format!("replay:{id}:request")) { return Err("Screen belongs to another window".into()); }
        }
    }
    let token = host.access_token(&base_url).await?;
    let url = format!(
        "{}/api/desktop/v1/replay/{}",
        base_url.trim_end_matches('/'),
        path.trim_start_matches('/')
    );
    let client = reqwest::Client::new();
    let request = match method.as_str() {
        "GET" => client.get(url),
        "POST" => client.post(url).json(&body),
        "PUT" => client.put(url).json(&body),
        _ => return Err("Unsupported replay request".into()),
    };
    let response = request
        .bearer_auth(token)
        .send()
        .await
        .map_err(|error| error.to_string())?;
    if !response.status().is_success() {
        let status = response.status();
        let detail = response.text().await.unwrap_or_default();
        return Err(format!("Replay request failed ({status}): {}", detail.chars().take(240).collect::<String>()));
    }
    response
        .json::<serde_json::Value>()
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn desktop_live_request(
    window: tauri::WebviewWindow,
    screen_id: Option<String>,
    base_url: String,
    path: String,
    method: String,
    body: serde_json::Value,
    host: tauri::State<'_, HostState>,
) -> Result<serde_json::Value, String> {
    if method != "GET" {
        if let Some(id) = &screen_id {
            if !host.owns_stream(window.label(), &format!("live:{id}:request")) { return Err("Screen belongs to another window".into()); }
        }
    }
    let token = host.access_token(&base_url).await?;
    let url = format!(
        "{}/api/desktop/v1/live/{}",
        base_url.trim_end_matches('/'),
        path.trim_start_matches('/')
    );
    // One shared client keeps connections alive instead of a new TCP/TLS
    // handshake per call. A GET (the 15 s health snapshot) gives up after 10 s;
    // a hung one used to hold the tick loop with no limit. Writes such as a
    // strike change can take minutes while history is fetched, so they keep
    // no timeout.
    static LIVE_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    let client = LIVE_CLIENT.get_or_init(reqwest::Client::new);
    let request = match method.as_str() {
        "GET" => client.get(url).timeout(Duration::from_secs(10)),
        "POST" => client.post(url).json(&body),
        "PUT" => client.put(url).json(&body),
        "DELETE" => client.delete(url),
        _ => return Err("Unsupported live request".into()),
    };
    let response = request
        .bearer_auth(token)
        .send()
        .await
        .map_err(|error| error.to_string())?;
    if !response.status().is_success() {
        return Err(format!("Live request failed ({})", response.status()));
    }
    response
        .json::<serde_json::Value>()
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn desktop_settings_request(
    base_url: String,
    path: String,
    method: String,
    body: serde_json::Value,
    host: tauri::State<'_, HostState>,
) -> Result<serde_json::Value, String> {
    // Account actions are independent of screen ownership. Keep this command
    // within the authenticated settings API rather than allowing arbitrary URLs.
    if path.starts_with('/') || path.split('/').any(|segment| segment == ".." || segment == ".") || path.contains('?') || path.contains('#') {
        return Err("Invalid settings path".into());
    }
    let token = tokio::time::timeout(Duration::from_secs(30), host.access_token(&base_url)).await.map_err(|_| "Account authentication timed out")??;
    let client = reqwest::Client::builder().timeout(Duration::from_secs(30)).build().map_err(|e| e.to_string())?;
    let url = format!("{}/api/desktop/v1/settings/{}", base_url.trim_end_matches('/'), path);
    let request = match method.as_str() {
        "GET" => client.get(url),
        "POST" => client.post(url).json(&body),
        "PUT" => client.put(url).json(&body),
        "DELETE" => client.delete(url),
        _ => return Err("Unsupported settings request".into()),
    };
    let response = request.bearer_auth(token).send().await.map_err(|e| e.to_string())?;
    let status = response.status();
    if !status.is_success() {
        let detail = response.text().await.unwrap_or_default();
        return Err(format!("Settings request failed ({status}): {detail}"));
    }
    if status == reqwest::StatusCode::NO_CONTENT { return Ok(serde_json::Value::Null); }
    response.json().await.map_err(|e| e.to_string())
}

fn valid_analysis_path(path: &str, method: &str) -> bool {
    let route = path.split('?').next().unwrap_or("");
    if route.is_empty() || route.starts_with('/') || route.contains('%') || route.contains('#') || route.contains('\\') || route.split('/').any(|s| s == "." || s == "..") { return false; }
    let valid_id = |id: &str| !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if method == "POST" {
        return matches!(route, "labels" | "performance/real-fees" | "pattern/strategies" | "pattern/categories" | "behavior/questions" | "behavior/marks" | "video-links" | "whatif" | "day-notes" | "day-notes/todos" | "day-notes/todos/status" | "review/themes" | "review/themes/rename" | "review/themes/archive" | "review/themes/restore" | "review/day" | "review/trades" | "playbook" | "playbook/notes")
            || route.strip_prefix("behavior/questions/").and_then(|rest| rest.split_once('/')).map(|(id, action)| valid_id(id) && matches!(action, "update" | "archive" | "restore")).unwrap_or(false);
    }
    if method == "DELETE" { return route == "snapshots" || route == "performance/real-fees" || route == "video-links" || route == "whatif" || route == "day-notes/todos" || route == "playbook"; }
    if method != "GET" { return false; }
    match route {
        "sessions" | "round-trips" | "labels" | "entry-tags" | "exit-tags" | "snapshots" | "performance" | "performance/swing" | "performance/cycles" | "performance/real-fees" |
        "data/historical" | "data/pre-session" | "data/options-historical" | "data/expiry" |
        "pattern/strategies" | "pattern/categories" | "pattern/chart/by-date" | "pattern/ohlc/equity" | "pattern/ohlc/options" |
        "behavior/questions" | "behavior/marks" | "behavior/marks/by-question" | "behavior/stats" | "behavior/habit-ledger" | "video-links" | "video-links/mine" | "whatif" | "whatif/range" | "day-notes" | "day-notes/todos" | "day-score" | "day-scores" | "day-summary" |
        "review/themes" | "review/card" | "review/cards" | "review/items" | "review/days" | "playbook" | "playbook/strategy" |
        "deep-dive/stats/all" | "deep-dive/practice/runs" | "deep-dive/practice/evaluate" => true,
        _ if route.starts_with("snapshots/") => route.strip_prefix("snapshots/").and_then(|p| p.strip_suffix("/candle")).map(valid_id).unwrap_or(false),
        _ => route.strip_prefix("sessions/").or_else(|| route.strip_prefix("performance/cycles/")).map(valid_id).unwrap_or(false),
    }
}

#[tauri::command]
async fn desktop_analysis_request(
    base_url: String,
    path: String,
    method: String,
    body: serde_json::Value,
    host: tauri::State<'_, HostState>,
) -> Result<serde_json::Value, String> {
    if !valid_analysis_path(&path, &method) { return Err("Invalid analysis request".into()); }
    let token = host.access_token(&base_url).await?;
    let client = reqwest::Client::new();
    let url = format!("{}/api/desktop/v1/analysis/{}", base_url.trim_end_matches('/'), path);
    let request = match method.as_str() {
        "GET" => client.get(url),
        "POST" => client.post(url).json(&body),
        "DELETE" => client.delete(url),
        _ => return Err("Unsupported analysis request".into()),
    };
    let response = request.bearer_auth(token).send().await.map_err(|e| e.to_string())?;
    let status = response.status();
    if !status.is_success() {
        let detail = response.text().await.unwrap_or_default();
        return Err(format!("Analysis request failed ({status}): {detail}"));
    }
    if status == reqwest::StatusCode::NO_CONTENT { return Ok(serde_json::Value::Null); }
    response.json().await.map_err(|e| e.to_string())
}

/// Allowlist for the Patterns, Chart Structures, Fine Structures and Deep Dive routes (`/api/desktop/v1/patterns/...`).
/// Mirrored by `validPatternsPath` in `src/patternsApi.ts`; keep the two in step.
fn valid_patterns_path(path: &str, method: &str) -> bool {
    let route = path.split('?').next().unwrap_or("");
    if route.is_empty() || route.starts_with('/') || route.contains('%') || route.contains('#') || route.contains('\\') || route.split('/').any(|s| s == "." || s == "..") { return false; }
    let id = |v: &str| !v.is_empty() && v.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    let symbol = |v: &str| !v.is_empty() && v.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '&');
    let date = |v: &str| v.len() == 10 && v.chars().all(|c| c.is_ascii_digit() || c == '-');
    let seg: Vec<&str> = route.split('/').collect();
    match (method, seg.as_slice()) {
        ("GET", ["pattern", "strategies" | "categories" | "charts"]) => true,
        ("GET", ["pattern", "chart", "by-date"]) => true,
        ("GET", ["pattern", "chart", v]) => id(v),
        ("GET", ["pattern", "ohlc", "equity" | "options"]) => true,
        ("GET", ["pattern", "traded"]) | ("GET", ["pattern", "traded", "summary"]) | ("POST", ["pattern", "traded", "save"]) => true,
        ("POST", ["pattern", "strategies" | "categories" | "chart" | "charts"]) => true,
        ("POST", ["pattern", "charts", "bulk-delete"]) => true,
        ("PUT" | "DELETE", ["pattern", "chart", v]) => id(v),
        ("GET", ["chart-structures", "types" | "structures"]) => true,
        ("GET", ["chart-structures", "structure", v]) => id(v),
        ("GET", ["chart-structures", "ohlc", s, d]) => symbol(s) && date(d),
        ("POST", ["chart-structures", "structure"]) => true,
        ("PUT" | "DELETE", ["chart-structures", "structure", v]) => id(v),
        ("GET", ["fine-structures", "definitions" | "flows"]) => true,
        ("GET", ["fine-structures", "flow", v]) => id(v),
        ("GET", ["fine-structures", "ohlc" | "ohlc-options", s, d]) => symbol(s) && date(d),
        ("POST", ["fine-structures", "definition" | "flow" | "search"]) => true,
        ("PUT" | "DELETE", ["fine-structures", "definition" | "flow", v]) => id(v),
        ("GET", ["deep-dive", "dives" | "dive" | "holidays" | "stats"]) => true,
        ("GET", ["deep-dive", "stats", "all"]) => true,
        ("GET", ["deep-dive", "practice", "strategies" | "runs" | "evaluate"]) | ("POST", ["deep-dive", "practice", "pick"]) => true,
        ("PUT", ["deep-dive", "setup"]) | ("DELETE", ["deep-dive", "setup"]) => true,
        ("PUT", ["deep-dive", "setup", "tag-values"]) => true,
        ("POST", ["deep-dive", "tags"]) | ("POST", ["deep-dive", "setup", "save-to-patterns" | "add"]) => true,
        ("POST", ["deep-dive", "tags", v, "update" | "archive" | "restore"]) => id(v),
        ("GET", ["data", "symbols" | "price-at" | "expiry"]) => true,
        ("GET", ["data", "options", "find-strike-by-price"]) => true,
        _ => false,
    }
}

#[tauri::command]
async fn desktop_patterns_request(
    base_url: String,
    path: String,
    method: String,
    body: serde_json::Value,
    host: tauri::State<'_, HostState>,
) -> Result<serde_json::Value, String> {
    if !valid_patterns_path(&path, &method) { return Err("Invalid patterns request".into()); }
    let token = host.access_token(&base_url).await?;
    let client = reqwest::Client::new();
    let url = format!("{}/api/desktop/v1/patterns/{}", base_url.trim_end_matches('/'), path);
    let request = match method.as_str() {
        "GET" => client.get(url),
        "POST" => client.post(url).json(&body),
        "PUT" => client.put(url).json(&body),
        "DELETE" => client.delete(url),
        _ => return Err("Unsupported patterns request".into()),
    };
    let response = request.bearer_auth(token).send().await.map_err(|e| e.to_string())?;
    let status = response.status();
    if !status.is_success() {
        let detail = response.text().await.unwrap_or_default();
        return Err(format!("Patterns request failed ({status}): {detail}"));
    }
    if status == reqwest::StatusCode::NO_CONTENT { return Ok(serde_json::Value::Null); }
    response.json().await.map_err(|e| e.to_string())
}

/// Allowlist for the Games routes (`/api/desktop/v1/games/...`). Only these three families exist (spec section 3.4):
/// `availability` and `window` are read-only market-data slices (served from G1), `state` is the progress record.
/// Mirrored by `validGamesPath` in `src/gamesApi.ts`; keep the two in step (parity tests in both).
fn valid_games_path(path: &str, method: &str) -> bool {
    let route = path.split('?').next().unwrap_or("");
    if route.is_empty() || route.starts_with('/') || route.contains('%') || route.contains('#') || route.contains('\\') || route.split('/').any(|s| s == "." || s == "..") { return false; }
    matches!((method, route), ("GET", "availability" | "window" | "state") | ("PUT", "state"))
}

#[tauri::command]
async fn desktop_games_request(
    window: tauri::WebviewWindow,
    base_url: String,
    path: String,
    method: String,
    body: serde_json::Value,
    host: tauri::State<'_, HostState>,
) -> Result<serde_json::Value, String> {
    // Games run in their own window only; no trading window can use this route family by accident.
    if window.label() != "games" { return Err("Games requests are only available from the Games window".into()); }
    if !valid_games_path(&path, &method) { return Err("Invalid games request".into()); }
    let token = tokio::time::timeout(Duration::from_secs(30), host.access_token(&base_url)).await.map_err(|_| "Games authentication timed out")??;
    let client = reqwest::Client::builder().timeout(Duration::from_secs(30)).build().map_err(|e| e.to_string())?;
    let url = format!("{}/api/desktop/v1/games/{}", base_url.trim_end_matches('/'), path);
    let request = match method.as_str() {
        "GET" => client.get(url),
        "PUT" => client.put(url).json(&body),
        _ => return Err("Unsupported games request".into()),
    };
    let response = request.bearer_auth(token).send().await.map_err(|e| e.to_string())?;
    let status = response.status();
    if !status.is_success() {
        let detail = response.text().await.unwrap_or_default();
        return Err(format!("Games request failed ({status}): {detail}"));
    }
    if status == reqwest::StatusCode::NO_CONTENT { return Ok(serde_json::Value::Null); }
    response.json().await.map_err(|e| e.to_string())
}

/// Open (or focus) the separate Games window. Only the main window may open it. The window holds no trading
/// state and owns no streams, so closing it needs no handoff; it is destroyed with the main window.
#[tauri::command]
async fn open_games_window(app: tauri::AppHandle, window: tauri::WebviewWindow) -> Result<(), String> {
    if window.label() != "main" { return Err("Only the main window can open Games".into()); }
    if let Some(existing) = app.get_webview_window("games") {
        existing.show().map_err(|error| error.to_string())?;
        existing.set_focus().map_err(|error| error.to_string())?;
        return Ok(());
    }
    WebviewWindowBuilder::new(&app, "games", WebviewUrl::App("index.html?window=games".into()))
        .title("Trade Matangi Games")
        .inner_size(1100.0, 760.0)
        .min_inner_size(800.0, 560.0)
        .build()
        .map_err(|error| error.to_string())?;
    Ok(())
}

#[tauri::command]
async fn desktop_drawing_request(
    window: tauri::WebviewWindow,
    screen_id: Option<String>,
    base_url: String,
    path: String,
    method: String,
    body: serde_json::Value,
    host: tauri::State<'_, HostState>,
) -> Result<serde_json::Value, String> {
    if method != "GET" {
        if let Some(id) = &screen_id {
            if !host.owns_stream(window.label(), &format!("screen:{id}:request")) { return Err("Screen belongs to another window".into()); }
        }
    }
    let is_screen_request = path.trim_start_matches('/').starts_with("screens");
    if is_screen_request && (method == "POST" || method == "PUT") {
        if let Some(id) = body.get("state").and_then(|s| s.get("id")).and_then(|s| s.as_str()) {
            if !host.owns_stream(window.label(), &format!("screen:{id}:save")) { return Err("Screen belongs to another window".into()); }
        }
    }
    let token = if is_screen_request {
        tokio::time::timeout(Duration::from_secs(4), host.access_token(&base_url)).await.map_err(|_| "Screen authentication timed out")??
    } else { tokio::time::timeout(Duration::from_secs(30), host.access_token(&base_url)).await.map_err(|_| "Trading authentication timed out")?? };
    let url = format!(
        "{}/api/desktop/v1/{}",
        base_url.trim_end_matches('/'),
        path.trim_start_matches('/')
    );
    let client = if is_screen_request {
        static SCREEN_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
        SCREEN_CLIENT
            .get_or_init(|| {
                reqwest::Client::builder()
                    .timeout(Duration::from_secs(4))
                    .build()
                    .expect("failed to build screen reqwest client")
            })
            .clone()
    } else {
        static TRADING_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
        TRADING_CLIENT
            .get_or_init(|| {
                reqwest::Client::builder()
                    .timeout(Duration::from_secs(30))
                    .build()
                    .expect("failed to build trading reqwest client")
            })
            .clone()
    };
    let request = match method.as_str() {
        "GET" => client.get(url),
        "POST" => client.post(url).json(&body),
        "PATCH" => client.patch(url).json(&body),
        "PUT" => client.put(url).json(&body),
        "DELETE" => client.delete(url).json(&body),
        _ => return Err("Unsupported drawing request".into()),
    };
    let response = request
        .bearer_auth(token)
        .send()
        .await
        .map_err(|error| error.to_string())?;
    let status = response.status();
    if !status.is_success() {
        let detail = response.text().await.unwrap_or_default();
        let request_kind = if path.trim_start_matches('/').starts_with("trading/") {
            "Trading"
        } else {
            "Desktop"
        };
        let suffix = if detail.is_empty() {
            String::new()
        } else {
            format!(": {}", detail.chars().take(500).collect::<String>())
        };
        return Err(format!(
            "{} request failed ({}){}",
            request_kind, status, suffix
        ));
    }
    if status.as_u16() == 204 {
        return Ok(serde_json::Value::Null);
    }
    response
        .json::<serde_json::Value>()
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn desktop_logout(app: tauri::AppHandle, base_url: String, host: tauri::State<'_, HostState>) -> Result<(), String> {
    let tokens = host.token().ok();
    clear_desktop_tokens()?;
    host.clear_tokens();
    host.transition_monitor(&app, "authentication_required");
    if let Some(tokens) = tokens {
        let result = reqwest::Client::builder().timeout(Duration::from_secs(3)).build().map_err(|error| error.to_string())?
            .post(format!("{}/api/auth/desktop/logout", base_url.trim_end_matches('/')))
            .json(&serde_json::json!({ "refresh_token": tokens.refresh_token }))
            .send()
            .await;
        if let Err(error) = result {
            diagnostic_log(&format!("desktop logout revoke failed: {error}"));
        }
    }
    Ok(())
}

fn cache_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let directory = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?;
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    Ok(directory.join("desktop-cache.sqlite3"))
}

static CACHE_SCHEMA_READY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Open the cache. The schema (and the WAL journal mode, which is stored in
/// the file) is set up once per process: the tick commands call this for every
/// tick, and running DDL each time kept the writer busy for no reason.
fn cache(app: &tauri::AppHandle) -> Result<rusqlite::Connection, String> {
    use std::sync::atomic::Ordering;
    let connection =
        rusqlite::Connection::open(cache_path(app)?).map_err(|error| error.to_string())?;
    connection
        .busy_timeout(Duration::from_secs(2))
        .map_err(|error| error.to_string())?;
    if !CACHE_SCHEMA_READY.load(Ordering::Acquire) {
        let _ = connection.query_row("PRAGMA journal_mode=WAL", [], |row| row.get::<_, String>(0));
        ensure_cache_schema(&connection)?;
        CACHE_SCHEMA_READY.store(true, Ordering::Release);
    }
    let _ = connection.execute_batch("PRAGMA synchronous=NORMAL;");
    Ok(connection)
}

fn ensure_cache_schema(connection: &rusqlite::Connection) -> Result<(), String> {
    connection.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS offline_mutations (
            id INTEGER PRIMARY KEY,
            kind TEXT NOT NULL,
            payload TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS desktop_live_ticks (
            stream_id TEXT NOT NULL,
            instrument_key TEXT NOT NULL,
            timestamp INTEGER NOT NULL,
            open REAL NOT NULL,
            high REAL NOT NULL,
            low REAL NOT NULL,
            close REAL NOT NULL,
            volume REAL,
            recorded_at INTEGER NOT NULL,
            PRIMARY KEY (stream_id, instrument_key, timestamp)
        );
        CREATE INDEX IF NOT EXISTS idx_desktop_live_ticks_lookup
            ON desktop_live_ticks (stream_id, instrument_key, timestamp);
        ",
    )
        .map_err(|error| error.to_string())?;
    Ok(())
}

/// Queue a screen/drawing write while offline. The server remains authoritative
/// and will reconcile by mutation ID and revision after reconnect.
#[tauri::command]
fn queue_offline_mutation(
    app: tauri::AppHandle,
    kind: String,
    payload: String,
) -> Result<i64, String> {
    let connection = cache(&app)?;
    connection
        .execute(
            "INSERT INTO offline_mutations (kind, payload) VALUES (?1, ?2)",
            [&kind, &payload],
        )
        .map_err(|error| error.to_string())?;
    Ok(connection.last_insert_rowid())
}

#[tauri::command]
fn pending_offline_mutations(app: tauri::AppHandle) -> Result<Vec<QueuedMutation>, String> {
    let connection = cache(&app)?;
    let mut statement = connection
        .prepare("SELECT id, kind, payload FROM offline_mutations ORDER BY id")
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([], |row| {
            Ok(QueuedMutation {
                id: row.get(0)?,
                kind: row.get(1)?,
                payload: row.get(2)?,
            })
        })
        .map_err(|error| error.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())?;
    Ok(rows)
}

#[tauri::command]
fn acknowledge_offline_mutation(app: tauri::AppHandle, id: i64) -> Result<(), String> {
    cache(&app)?
        .execute("DELETE FROM offline_mutations WHERE id = ?1", [id])
        .map_err(|error| error.to_string())?;
    Ok(())
}

// The tick commands are async and run on the blocking pool: a plain
// `#[tauri::command] fn` runs on the main thread, and one SQLite write per
// tick per tile there delayed everything else the window does (issue #925).
#[tauri::command]
async fn record_desktop_live_tick(
    app: tauri::AppHandle,
    stream_id: String,
    instrument_key: String,
    tick: DesktopLiveTick,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let connection = cache(&app)?;
        record_desktop_live_tick_in_connection(&connection, stream_id, instrument_key, tick)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn record_desktop_live_tick_in_connection(
    connection: &rusqlite::Connection,
    stream_id: String,
    instrument_key: String,
    tick: DesktopLiveTick,
) -> Result<(), String> {
    let recorded_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_secs() as i64)
        .unwrap_or(0);
    connection
        .execute(
            "
            INSERT INTO desktop_live_ticks
                (stream_id, instrument_key, timestamp, open, high, low, close, volume, recorded_at)
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
            ON CONFLICT(stream_id, instrument_key, timestamp) DO UPDATE SET
                open = excluded.open,
                high = excluded.high,
                low = excluded.low,
                close = excluded.close,
                volume = excluded.volume,
                recorded_at = excluded.recorded_at
            ",
            rusqlite::params![
                stream_id,
                instrument_key,
                tick.timestamp,
                tick.open,
                tick.high,
                tick.low,
                tick.close,
                tick.volume,
                recorded_at,
            ],
        )
        .map_err(|error| error.to_string())?;
    Ok(())
}

/// Persist a reconciled refresh in one native call.  The cache stores raw
/// seconds only; chart candles never enter this table.
#[tauri::command]
async fn record_desktop_live_ticks(
    app: tauri::AppHandle,
    stream_id: String,
    instrument_key: String,
    ticks: Vec<DesktopLiveTick>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let connection = cache(&app)?;
        record_desktop_live_ticks_in_connection(&connection, stream_id, instrument_key, ticks)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn record_desktop_live_ticks_in_connection(
    connection: &rusqlite::Connection,
    stream_id: String,
    instrument_key: String,
    ticks: Vec<DesktopLiveTick>,
) -> Result<(), String> {
    let recorded_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_secs() as i64)
        .unwrap_or(0);
    let transaction = connection
        .unchecked_transaction()
        .map_err(|error| error.to_string())?;
    let mut statement = transaction
        .prepare(
            "
            INSERT INTO desktop_live_ticks
                (stream_id, instrument_key, timestamp, open, high, low, close, volume, recorded_at)
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
            ON CONFLICT(stream_id, instrument_key, timestamp) DO UPDATE SET
                open = excluded.open,
                high = excluded.high,
                low = excluded.low,
                close = excluded.close,
                volume = excluded.volume,
                recorded_at = excluded.recorded_at
            ",
        )
        .map_err(|error| error.to_string())?;
    for tick in ticks {
        statement
            .execute(rusqlite::params![
                stream_id,
                instrument_key,
                tick.timestamp,
                tick.open,
                tick.high,
                tick.low,
                tick.close,
                tick.volume,
                recorded_at,
            ])
            .map_err(|error| error.to_string())?;
    }
    drop(statement);
    transaction.commit().map_err(|error| error.to_string())
}

#[tauri::command]
fn desktop_live_ticks(
    app: tauri::AppHandle,
    stream_id: String,
    instrument_key: String,
    since_timestamp: Option<i64>,
) -> Result<Vec<DesktopLiveTick>, String> {
    let connection = cache(&app)?;
    desktop_live_ticks_in_connection(&connection, stream_id, instrument_key, since_timestamp)
}

fn desktop_live_ticks_in_connection(
    connection: &rusqlite::Connection,
    stream_id: String,
    instrument_key: String,
    since_timestamp: Option<i64>,
) -> Result<Vec<DesktopLiveTick>, String> {
    let mut statement = connection
        .prepare(
            "
            SELECT timestamp, open, high, low, close, volume
            FROM desktop_live_ticks
            WHERE stream_id = ?1
              AND instrument_key = ?2
              AND (?3 IS NULL OR timestamp >= ?3)
            ORDER BY timestamp
            ",
        )
        .map_err(|error| error.to_string())?;
    let ticks = statement
        .query_map(
            rusqlite::params![stream_id, instrument_key, since_timestamp],
            |row| {
                Ok(DesktopLiveTick {
                    timestamp: row.get(0)?,
                    open: row.get(1)?,
                    high: row.get(2)?,
                    low: row.get(3)?,
                    close: row.get(4)?,
                    volume: row.get(5)?,
                })
            },
        )
        .map_err(|error| error.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())?;
    Ok(ticks)
}

#[tauri::command]
fn clear_desktop_live_ticks(app: tauri::AppHandle, stream_id: String) -> Result<(), String> {
    cache(&app)?
        .execute("DELETE FROM desktop_live_ticks WHERE stream_id = ?1", [stream_id])
        .map_err(|error| error.to_string())?;
    Ok(())
}

/// Durable native state: it continues receiving stream events with no WebView listener.
#[derive(Clone)]
pub struct HostState(Arc<Mutex<LatestState>>, Arc<tokio::sync::Mutex<()>>, Arc<Notify>);

impl Default for HostState {
    fn default() -> Self {
        Self(Arc::new(Mutex::new(LatestState::default())), Arc::new(tokio::sync::Mutex::new(())), Arc::new(Notify::new()))
    }
}

#[derive(Clone)]
struct ScreenWindowState { token: String, ready: bool }

#[derive(Default)]
struct LatestState {
    last_event_id: u64,
    latest_payload: String,
    connection: String,
    connection_revision: u64,
    monitor_url: Option<String>,
    monitor_generation: u64,
    monitor_failures: u8,
    monitor_started: bool,
    tokens: Option<TokenBundle>,
    pending_google_token: Option<String>,
    token_expires_at: Option<SystemTime>,
    streams: HashMap<String, NativeStreamState>,
    screen_windows: HashMap<String, ScreenWindowState>,
}

struct NativeStreamState {
    last_event_id: u64,
    latest_payload: serde_json::Value,
    pending_payloads: Vec<serde_json::Value>,
    events_dropped: bool,
    connection: String,
    abort: AbortHandle,
}

impl HostState {
    fn configure_monitor(&self, base_url: String) -> (bool, bool, Option<ConnectionSnapshot>) {
        let mut state = self.0.lock().expect("host state lock");
        let changed = state.monitor_url.as_deref() != Some(base_url.as_str());
        let mut snapshot = None;
        if changed {
            state.monitor_url = Some(base_url);
            state.monitor_generation += 1;
            state.monitor_failures = 0;
            if !state.connection.is_empty() && state.connection != "authentication_required" && state.connection != "reconnecting" {
                state.connection = "reconnecting".into();
                state.connection_revision += 1;
                snapshot = Some(ConnectionSnapshot { connection: state.connection.clone(), revision: state.connection_revision });
            }
        }
        let start = !state.monitor_started;
        state.monitor_started = true;
        (start, changed, snapshot)
    }
    fn has_tokens_in_memory(&self) -> bool {
        self.0.lock().expect("host state lock").tokens.is_some()
    }
    fn acknowledge_screen(&self, id: &str, token: &str, label: &str) -> Result<(), String> {
        if label != format!("screen:{id}") { return Err("Wrong screen window".into()); }
        let mut state = self.0.lock().map_err(|e| e.to_string())?;
        let entry = state.screen_windows.get_mut(id).ok_or("Screen handoff expired")?;
        if entry.token != token { return Err("Obsolete screen handoff".into()); }
        entry.ready = true;
        Ok(())
    }
    fn owns_stream_in(state: &LatestState, label: &str, key: &str) -> bool {
        let Some(id) = key.split(':').nth(1) else { return label == "main"; };
        match state.screen_windows.get(id) {
            Some(owner) if owner.ready => label == format!("screen:{id}"),
            _ => label == "main",
        }
    }
    fn owns_stream(&self, label: &str, key: &str) -> bool {
        Self::owns_stream_in(&self.0.lock().expect("host state lock"), label, key)
    }
    fn release_screen(&self, id: &str, token: &str) {
        let mut state = self.0.lock().expect("host state lock");
        if state.screen_windows.get(id).map(|s| s.token.as_str()) != Some(token) { return; }
        let was_ready = state.screen_windows.remove(id).map(|s| s.ready).unwrap_or(false);
        if was_ready {
            let keys: Vec<_> = state.streams.keys().filter(|key| key.split(':').nth(1) == Some(id)).cloned().collect();
            for key in keys { if let Some(stream) = state.streams.remove(&key) { stream.abort.abort(); } }
        }
        diagnostic_log(&format!("screen released id={id} token={token}"));
    }
    fn stop_window_streams(&self, label: &str) {
        let mut state = self.0.lock().expect("host state lock");
        let keys: Vec<_> = state.streams.keys().filter(|key| Self::owns_stream_in(&state, label, key)).cloned().collect();
        for key in keys { if let Some(stream) = state.streams.remove(&key) { stream.abort.abort(); } }
    }

    pub fn record(&self, event_id: u64, payload: String) {
        let mut state = self.0.lock().expect("host state lock");
        if event_id > state.last_event_id {
            state.last_event_id = event_id;
            state.latest_payload = payload;
        }
    }
    fn snapshot(&self) -> HostSnapshot {
        let state = self.0.lock().expect("host state lock");
        HostSnapshot {
            last_event_id: state.last_event_id,
            latest_payload: state.latest_payload.clone(),
            connection: state.connection.clone(),
        }
    }
    fn connection_snapshot(&self) -> ConnectionSnapshot {
        let state = self.0.lock().expect("host state lock");
        ConnectionSnapshot { connection: state.connection.clone(), revision: state.connection_revision }
    }
    fn set_connection(&self, connection: &str) -> Option<ConnectionSnapshot> {
        let mut state = self.0.lock().expect("host state lock");
        if state.connection == connection { return None; }
        state.connection = connection.into();
        state.connection_revision += 1;
        Some(ConnectionSnapshot { connection: state.connection.clone(), revision: state.connection_revision })
    }
    fn transition_monitor(&self, app: &tauri::AppHandle, connection: &str) {
        let mut state = self.0.lock().expect("host state lock");
        state.monitor_generation += 1;
        state.monitor_failures = 0;
        let snapshot = if state.connection != connection {
            state.connection = connection.into();
            state.connection_revision += 1;
            Some(ConnectionSnapshot { connection: state.connection.clone(), revision: state.connection_revision })
        } else { None };
        let monitor_started = state.monitor_started;
        drop(state);
        if let Some(snapshot) = snapshot { let _ = app.emit(CONNECTION_STATE_EVENT, snapshot); }
        if monitor_started { self.2.notify_one(); }
    }
    fn apply_probe_result(&self, app: &tauri::AppHandle, generation: u64, result: &str) {
        if let Some(snapshot) = self.record_probe_result(generation, result) {
            let _ = app.emit(CONNECTION_STATE_EVENT, snapshot);
        }
    }
    fn record_probe_result(&self, generation: u64, result: &str) -> Option<ConnectionSnapshot> {
        let snapshot = {
            let mut state = self.0.lock().expect("host state lock");
            if state.monitor_generation != generation { return None; }
            if result == "offline" {
                state.monitor_failures = state.monitor_failures.saturating_add(1);
                if state.connection == "connected" && state.monitor_failures < 2 { return None; }
            } else {
                state.monitor_failures = 0;
            }
            if state.connection == result { return None; }
            state.connection = result.into();
            state.connection_revision += 1;
            ConnectionSnapshot { connection: state.connection.clone(), revision: state.connection_revision }
        };
        Some(snapshot)
    }
    fn start_stream(&self, key: &str, abort: AbortHandle, label: &str) -> Result<(), String> {
        let mut state = self.0.lock().expect("host state lock");
        if !Self::owns_stream_in(&state, label, key) { abort.abort(); return Err("Screen belongs to another window".into()); }
        if let Some(existing) = state.streams.remove(key) {
            existing.abort.abort();
        }
        state.streams.insert(
            key.into(),
            NativeStreamState {
                last_event_id: 0,
                latest_payload: serde_json::Value::Null,
                pending_payloads: Vec::new(),
                events_dropped: false,
                connection: "reconnecting".into(),
                abort,
            },
        );
        Ok(())
    }
    fn stop_stream(&self, key: &str, label: &str) {
        let mut state = self.0.lock().expect("host state lock");
        if !Self::owns_stream_in(&state, label, key) { return; }
        if let Some(existing) = state.streams.remove(key) {
            existing.abort.abort();
        }
    }
    fn set_stream_connection(&self, key: &str, connection: &str) {
        if let Some(stream) = self.0.lock().expect("host state lock").streams.get_mut(key) {
            stream.connection = connection.into();
        }
    }
    fn record_stream(&self, key: &str, event_id: u64, payload: serde_json::Value) {
        if let Some(stream) = self.0.lock().expect("host state lock").streams.get_mut(key) {
            if event_id >= stream.last_event_id {
                stream.last_event_id = event_id;
                stream.latest_payload = payload.clone();
                stream.pending_payloads.push(payload);
                if stream.pending_payloads.len() > 1024 {
                    let remove = stream.pending_payloads.len() - 1024;
                    stream.pending_payloads.drain(..remove);
                    stream.events_dropped = true;
                }
            }
        }
    }
    fn stream_snapshot(&self, key: &str, label: &str) -> Result<DesktopStreamSnapshot, String> {
        let mut state = self.0.lock().expect("host state lock");
        if !Self::owns_stream_in(&state, label, key) { return Err("Screen belongs to another window".into()); }
        let Some(stream) = state.streams.get_mut(key) else {
            return Ok(DesktopStreamSnapshot {
                key: key.into(),
                last_event_id: 0,
                latest_payload: serde_json::Value::Null,
                connection: "offline".into(),
                events_dropped: false,
            });
        };
        let latest_payload = if stream.pending_payloads.len() > 1 {
            let events = std::mem::take(&mut stream.pending_payloads);
            serde_json::json!({"type": "batch", "events": events})
        } else if stream.pending_payloads.len() == 1 {
            stream.pending_payloads.pop().unwrap_or_else(|| stream.latest_payload.clone())
        } else {
            stream.latest_payload.clone()
        };
        let events_dropped = std::mem::take(&mut stream.events_dropped);
        Ok(DesktopStreamSnapshot {
            key: key.into(),
            last_event_id: stream.last_event_id,
            latest_payload,
            connection: stream.connection.clone(),
            events_dropped,
        })
    }
    fn stream_cursor(&self, key: &str) -> u64 {
        self.0
            .lock()
            .expect("host state lock")
            .streams
            .get(key)
            .map(|value| value.last_event_id)
            .unwrap_or(0)
    }
    fn set_tokens(&self, tokens: TokenBundle) {
        let expires_at = SystemTime::now() + Duration::from_secs(tokens.expires_in);
        let mut state = self.0.lock().expect("host state lock");
        state.tokens = Some(tokens);
        state.token_expires_at = Some(expires_at);
    }
    fn clear_tokens(&self) {
        let mut state = self.0.lock().expect("host state lock");
        state.tokens = None;
        state.pending_google_token = None;
        for (_, stream) in state.streams.drain() {
            stream.abort.abort();
        }
    }
    fn set_pending_google_token(&self, token: String) {
        self.0.lock().expect("host state lock").pending_google_token = Some(token);
    }
    fn take_pending_google_token(&self) -> Option<String> {
        self.0.lock().expect("host state lock").pending_google_token.take()
    }
    fn token(&self) -> Result<TokenBundle, String> {
        if let Some(tokens) = self.0.lock().expect("host state lock").tokens.clone() {
            diagnostic_log("credential read: host memory");
            return Ok(tokens);
        }
        let tokens = stored_tokens()?;
        let mut state = self.0.lock().expect("host state lock");
        state.tokens = Some(tokens.clone());
        // A persisted bundle may have expired while the app was closed. Force
        // the first API call to rotate it instead of trusting expires_in.
        state.token_expires_at = Some(SystemTime::UNIX_EPOCH);
        Ok(tokens)
    }

    async fn access_token(&self, base_url: &str) -> Result<String, String> {
        let needs_refresh = {
            let state = self.0.lock().expect("host state lock");
            match (&state.tokens, state.token_expires_at) {
                (Some(_), Some(expires_at)) => expires_at <= SystemTime::now() + TOKEN_REFRESH_SKEW,
                _ => true,
            }
        };
        let tokens = self.token()?;
        if !needs_refresh {
            return Ok(tokens.access_token);
        }
        let _refresh_guard = self.1.lock().await;
        let still_needs_refresh = {
            let state = self.0.lock().expect("host state lock");
            state.token_expires_at.map(|expires_at| expires_at <= SystemTime::now() + TOKEN_REFRESH_SKEW).unwrap_or(true)
        };
        if still_needs_refresh {
            diagnostic_log("credential refresh: starting");
            let refreshed = refresh_desktop_tokens(base_url, &tokens.refresh_token).await?;
            persist_desktop_tokens(&refreshed)?;
            self.set_tokens(refreshed.clone());
            diagnostic_log("credential refresh: success");
            return Ok(refreshed.access_token);
        }
        self.0.lock().expect("host state lock").tokens.as_ref().map(|value| value.access_token.clone()).ok_or_else(|| "Desktop session is not authenticated".into())
    }
}

#[tauri::command]
fn host_snapshot(host: tauri::State<HostState>) -> HostSnapshot {
    host.snapshot()
}

#[tauri::command]
async fn desktop_stream_snapshot(window: tauri::WebviewWindow, key: String, host: tauri::State<'_, HostState>) -> Result<DesktopStreamSnapshot, String> {
    host.stream_snapshot(&key, window.label())
}

/// The WebView uses this for renderer-side failures and chart-operation
/// breadcrumbs. It is deliberately a write-only journal; no diagnostic data
/// is returned to JavaScript.
#[tauri::command]
async fn record_desktop_renderer_diagnostic(kind: String, payload: serde_json::Value) {
    // The renderer sends one of these per tick; the file write stays off the main thread.
    let _ = tauri::async_runtime::spawn_blocking(move || live_diagnostic(&format!("renderer:{kind}"), &payload)).await;
}

#[tauri::command]
fn stop_desktop_stream(window: tauri::WebviewWindow, key: String, host: tauri::State<HostState>) {
    host.stop_stream(&key, window.label());
}

fn desktop_api_url(base_url: &str, path: &str) -> String {
    format!(
        "{}/api/desktop/v1/{}",
        base_url.trim_end_matches('/'),
        path.trim_start_matches('/')
    )
}

async fn fetch_stream_snapshot(
    client: &reqwest::Client,
    base_url: &str,
    snapshot_path: &str,
    host: &HostState,
) -> Result<serde_json::Value, String> {
    let token = host.access_token(base_url).await?;
    let response = client
        .get(desktop_api_url(base_url, snapshot_path))
        .bearer_auth(token)
        .send()
        .await
        .map_err(|error| error.to_string())?;
    if !response.status().is_success() {
        return Err(format!("Snapshot request failed ({})", response.status()));
    }
    response
        .json::<serde_json::Value>()
        .await
        .map_err(|error| error.to_string())
}

fn parse_sse_frame(frame: &str) -> (Option<u64>, Option<String>, Option<String>) {
    let id = frame
        .lines()
        .find_map(|line| line.strip_prefix("id: "))
        .and_then(|id| id.parse().ok());
    let event = frame
        .lines()
        .find_map(|line| line.strip_prefix("event: "))
        .map(str::to_string);
    let data = frame
        .lines()
        .filter_map(|line| line.strip_prefix("data: "))
        .collect::<Vec<_>>()
        .join("\n");
    let data = if data.is_empty() { None } else { Some(data) };
    (id, event, data)
}

fn trading_event_wakes_renderer(key: &str, payload: &serde_json::Value) -> bool {
    // Quote ticks stay batched; committed trading changes wake
    // only the owning renderer, which drains the ordered native event buffer.
    key.starts_with("paper:") && payload.get("type").and_then(|value| value.as_str()) != Some("tick")
}

fn replay_event_wakes_renderer(key: &str) -> bool {
    key.starts_with("replay:")
}

#[tauri::command]
async fn start_desktop_stream(
    window: tauri::WebviewWindow,
    base_url: String,
    key: String,
    events_path: String,
    snapshot_path: String,
    host: tauri::State<'_, HostState>,
) -> Result<(), String> {
    let host = host.inner().clone();
    if !host.owns_stream(window.label(), &key) { return Err("Screen belongs to another window".into()); }
    let stream_host = host.clone();
    let stream_key = key.clone();
    let stream_app = window.app_handle().clone();
    let stream_label = window.label().to_string();
    let (ready_tx, ready_rx) = tokio::sync::oneshot::channel();
    let task = tokio::spawn(async move {
        let _ = ready_rx.await;
        let client = reqwest::Client::new();
        let mut backoff = 1_u64;
        loop {
            stream_host.set_stream_connection(&stream_key, "reconnecting");
            let token = match stream_host.access_token(&base_url).await {
                Ok(token) => token,
                Err(error) => {
                    diagnostic_log(&format!("desktop stream auth failed: {error}"));
                    stream_host.set_stream_connection(&stream_key, "authentication_required");
                    tokio::time::sleep(Duration::from_secs(backoff)).await;
                    backoff = (backoff * 2).min(30);
                    continue;
                }
            };
            let mut request = client
                .get(desktop_api_url(&base_url, &events_path))
                .bearer_auth(token)
                .header("Accept", "text/event-stream");
            let event_id = stream_host.stream_cursor(&stream_key);
            if event_id > 0 {
                request = request.header("Last-Event-ID", event_id.to_string());
            }
            match request.send().await {
                Ok(response) if response.status().is_success() => {
                    stream_host.set_stream_connection(&stream_key, "connected");
                    backoff = 1;
                    let mut stream = response.bytes_stream();
                    let mut buffer = String::new();
                    while let Some(chunk) = stream.next().await {
                        let bytes = match chunk {
                            Ok(bytes) => bytes,
                            Err(error) => {
                                diagnostic_log(&format!("desktop stream read failed: {error}"));
                                break;
                            }
                        };
                        buffer.push_str(&String::from_utf8_lossy(&bytes));
                        while let Some(end) = buffer.find("\n\n") {
                            let frame = buffer[..end].to_string();
                            buffer = buffer[end + 2..].to_string();
                            let (id, event_name, data) = parse_sse_frame(&frame);
                            let event_id = id.unwrap_or_else(|| stream_host.stream_cursor(&stream_key));
                            if let Some(data) = data {
                                if let Ok(payload) = serde_json::from_str::<serde_json::Value>(&data) {
                                    if payload.get("type").and_then(|value| value.as_str()) == Some("candle") {
                                        live_diagnostic("native_sse_candle", &serde_json::json!({
                                            "stream_key": &stream_key,
                                            "event_id": event_id,
                                            "event": &payload,
                                        }));
                                    } else {
                                        live_diagnostic("native_sse_event", &serde_json::json!({
                                            "stream_key": &stream_key,
                                            "event_id": event_id,
                                            "type": payload.get("type"),
                                        }));
                                    }
                                    let wake = trading_event_wakes_renderer(&stream_key, &payload);
                                    let replay_wake = replay_event_wakes_renderer(&stream_key);
                                    let swing_wake = stream_key.starts_with("swing:");
                                    stream_host.record_stream(&stream_key, event_id, payload);
                                    if (wake || replay_wake || swing_wake) && stream_host.owns_stream(&stream_label, &stream_key) {
                                        let event_name = if swing_wake { "desktop-swing-events-available" } else if replay_wake { "desktop-replay-events-available" } else { "desktop-trading-events-available" };
                                        let _ = stream_app.emit_to(stream_label.as_str(), event_name, serde_json::json!({
                                            "key": &stream_key, "event_id": event_id,
                                        }));
                                    }
                                } else {
                                    live_diagnostic("native_sse_parse_failed", &serde_json::json!({
                                        "stream_key": &stream_key,
                                        "event_id": event_id,
                                        "event": event_name,
                                    }));
                                    let snapshot_started = SystemTime::now();
                                    if let Ok(snapshot) = fetch_stream_snapshot(&client, &base_url, &snapshot_path, &stream_host).await {
                                        let elapsed_ms = snapshot_started.elapsed().map(|value| value.as_millis()).unwrap_or(0);
                                        live_diagnostic("native_snapshot_recovery_received", &serde_json::json!({
                                            "stream_key": &stream_key,
                                            "event_id": event_id,
                                            "elapsed_ms": elapsed_ms,
                                            "bytes": snapshot.to_string().len(),
                                        }));
                                        stream_host.record_stream(&stream_key, event_id, snapshot);
                                        if (stream_key.starts_with("paper:") || stream_key.starts_with("swing:")) && stream_host.owns_stream(&stream_label, &stream_key) {
                                            let wake_event = if stream_key.starts_with("swing:") { "desktop-swing-events-available" } else { "desktop-trading-events-available" };
                                            let _ = stream_app.emit_to(stream_label.as_str(), wake_event, serde_json::json!({
                                                "key": &stream_key, "event_id": event_id,
                                            }));
                                        }
                                    } else {
                                        live_diagnostic("native_snapshot_recovery_failed", &serde_json::json!({
                                            "stream_key": &stream_key,
                                            "event_id": event_id,
                                            "event": event_name,
                                        }));
                                    }
                                }
                            }
                        }
                    }
                }
                Ok(response) if response.status().as_u16() == 401 => {
                    stream_host.set_stream_connection(&stream_key, "authentication_required");
                }
                Ok(response) => {
                    if stream_key.starts_with("swing:") && response.status().as_u16() == 404 && events_path.contains("/charts/watch/") {
                        stream_host.record_stream(&stream_key, 0, serde_json::json!({"type":"chart_watch_expired"}));
                        let _ = stream_app.emit_to(stream_label.as_str(), "desktop-swing-events-available", serde_json::json!({"key": &stream_key}));
                    }
                    diagnostic_log(&format!("desktop stream connect failed: {}", response.status()));
                    stream_host.set_stream_connection(&stream_key, "offline");
                }
                Err(error) => {
                    diagnostic_log(&format!("desktop stream connect error: {error}"));
                    stream_host.set_stream_connection(&stream_key, "offline");
                }
            }
            tokio::time::sleep(Duration::from_secs(backoff)).await;
            backoff = (backoff * 2).min(30);
        }
    });
    host.start_stream(&key, task.abort_handle(), window.label())?;
    let _ = ready_tx.send(());
    Ok(())
}

#[tauri::command]
async fn start_sse_subscription(
    url: String,
    host: tauri::State<'_, HostState>,
) -> Result<(), String> {
    let host = host.inner().clone();
    let access_token = host.token()?.access_token;
    tauri::async_runtime::spawn(async move {
        let client = reqwest::Client::new();
        let mut backoff = 1_u64;
        loop {
            let _ = host.set_connection("reconnecting");
            let mut request = client
                .get(&url)
                .bearer_auth(&access_token)
                .header("Accept", "text/event-stream");
            let event_id = host.snapshot().last_event_id;
            if event_id > 0 {
                request = request.header("Last-Event-ID", event_id.to_string());
            }
            match request.send().await {
                Ok(response) if response.status().is_success() => {
                    let _ = host.set_connection("connected");
                    backoff = 1;
                    let mut stream = response.bytes_stream();
                    let mut buffer = String::new();
                    while let Some(Ok(bytes)) = stream.next().await {
                        buffer.push_str(&String::from_utf8_lossy(&bytes));
                        while let Some(end) = buffer.find("\n\n") {
                            let frame = buffer[..end].to_string();
                            buffer = buffer[end + 2..].to_string();
                            let id = frame
                                .lines()
                                .find_map(|line| line.strip_prefix("id: "))
                                .and_then(|id| id.parse().ok());
                            let data = frame.lines().find_map(|line| line.strip_prefix("data: "));
                            if let (Some(id), Some(data)) = (id, data) {
                                host.record(id, data.into());
                            }
                        }
                    }
                }
                _ => { let _ = host.set_connection("offline"); }
            }
            tokio::time::sleep(std::time::Duration::from_secs(backoff)).await;
            backoff = (backoff * 2).min(30);
        }
    });
    Ok(())
}


// ---------------------------------------------------------------------------------------------
// Trading Video Maker (Phase 24): local ffmpeg jobs, file pickers.
// ---------------------------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FfmpegStatus {
    available: bool,
    path: Option<String>,
    version: Option<String>,
}

#[tauri::command]
async fn ffmpeg_status() -> Result<FfmpegStatus, String> {
    tauri::async_runtime::spawn_blocking(|| match video::resolve_ffmpeg() {
        Some((path, version)) => FfmpegStatus { available: true, path: Some(path.to_string_lossy().into_owned()), version: Some(version) },
        None => FfmpegStatus { available: false, path: None, version: None },
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn youtube_status() -> Result<youtube::YoutubeStatus, String> {
    youtube::status().await
}

/// Opens Google's consent page in the system browser and stores the upload permission.
#[tauri::command]
async fn youtube_connect(base_url: String) -> Result<(), String> {
    youtube::connect(&base_url).await
}

#[tauri::command]
async fn youtube_disconnect() -> Result<(), String> {
    youtube::disconnect().await
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct UploadEvent {
    job_id: String,
    /// "progress" | "done" | "error" | "cancelled"
    status: String,
    percent: f64,
    message: String,
    video_id: Option<String>,
    url: Option<String>,
    /// The visibility YouTube applied (it can force "private").
    privacy: Option<String>,
}

fn upload_event(job_id: &str, status: &str, percent: f64, message: String) -> UploadEvent {
    UploadEvent { job_id: job_id.to_string(), status: status.to_string(), percent, message, video_id: None, url: None, privacy: None }
}

/// Starts an upload of a finished mp4. Returns the job id at once; progress and the result arrive as
/// `desktop-youtube-progress` events. Only one upload runs at a time.
#[tauri::command]
async fn youtube_upload_start(
    app: tauri::AppHandle,
    state: tauri::State<'_, youtube_upload::UploadState>,
    request: youtube_upload::UploadRequest,
) -> Result<String, String> {
    youtube_upload::validate(&request)?;
    let token = youtube::access_token().await?;
    let control = Arc::new(youtube_upload::UploadControl::default());
    {
        let mut slot = state.0.lock().map_err(|_| "Upload state is locked".to_string())?;
        if slot.is_some() {
            return Err("An upload is already running.".into());
        }
        *slot = Some(control.clone());
    }
    let job_id = format!("{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0));
    let slot = state.0.clone();
    let id = job_id.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let emit_app = app.clone();
        let emit_id = id.clone();
        let outcome = youtube_upload::run_upload(&youtube_upload::UploadConfig::default(), &token, &request, &control, &mut |percent, message| {
            let _ = emit_app.emit("desktop-youtube-progress", upload_event(&emit_id, "progress", percent, message));
        });
        let event = match outcome {
            Ok(done) => {
                let mut e = upload_event(&id, "done", 100.0, "Uploaded".into());
                e.video_id = Some(done.video_id);
                e.url = Some(done.url);
                e.privacy = Some(done.privacy);
                e
            }
            Err(youtube_upload::UploadError::Cancelled) => upload_event(&id, "cancelled", 0.0, "Cancelled".into()),
            Err(youtube_upload::UploadError::Failed(message)) => upload_event(&id, "error", 0.0, message),
        };
        if let Ok(mut guard) = slot.lock() {
            *guard = None;
        }
        let _ = app.emit("desktop-youtube-progress", event);
    });
    Ok(job_id)
}

#[tauri::command]
fn youtube_upload_cancel(state: tauri::State<'_, youtube_upload::UploadState>) -> Result<(), String> {
    if let Some(control) = state.0.lock().map_err(|_| "Upload state is locked".to_string())?.as_ref() {
        control.cancel();
    }
    Ok(())
}

/// Opens an uploaded video in the system browser. Only a well-formed video id is accepted.
#[tauri::command]
fn youtube_open_video(video_id: String) -> Result<(), String> {
    if !youtube_upload::is_video_id(&video_id) {
        return Err("That is not a YouTube video id.".into());
    }
    open_external_url(&youtube_upload::watch_url(&video_id))
}

/// Changes an uploaded video's visibility. Needs the optional "manage your videos" permission on the connection.
#[tauri::command]
async fn youtube_set_visibility(video_id: String, privacy: String) -> Result<String, String> {
    if !youtube_upload::is_video_id(&video_id) {
        return Err("That is not a YouTube video id.".into());
    }
    let token = youtube::manage_token().await?;
    tauri::async_runtime::spawn_blocking(move || youtube_visibility::set_visibility(youtube_upload::API_BASE, &token, &video_id, &privacy))
        .await
        .map_err(|e| e.to_string())?
}

/// Lets the user pick the mp4 to upload (the finished video is offered by default).
#[tauri::command]
async fn pick_mp4_file() -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        rfd::FileDialog::new().set_title("Choose the video to upload").add_filter("MP4 video", &["mp4"]).pick_file().map(|f| f.to_string_lossy().into_owned())
    })
    .await
    .map_err(|e| e.to_string())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PickedRecording {
    video_path: String,
    /// Contents of `<video name>.rec.json` when it sits beside the video.
    meta_json: Option<String>,
}

const MAX_META_BYTES: u64 = 50 * 1024 * 1024;

fn read_small_text(path: &std::path::Path) -> Result<String, String> {
    let size = std::fs::metadata(path).map_err(|e| format!("Could not read {}: {e}", path.display()))?.len();
    if size > MAX_META_BYTES {
        return Err("That file is too large to be recording metadata.".into());
    }
    std::fs::read_to_string(path).map_err(|e| format!("Could not read {}: {e}", path.display()))
}

#[tauri::command]
async fn pick_recording() -> Result<Option<PickedRecording>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let Some(video) = rfd::FileDialog::new().set_title("Choose a screen recording").add_filter("Screen recording", &["webm"]).pick_file() else {
            return Ok(None);
        };
        let meta_path = video.with_extension("rec.json");
        let meta_json = if meta_path.is_file() { read_small_text(&meta_path).ok() } else { None };
        Ok(Some(PickedRecording { video_path: video.to_string_lossy().into_owned(), meta_json }))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn pick_meta_file() -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let Some(file) = rfd::FileDialog::new().set_title("Choose the recording's .rec.json file").add_filter("Recording metadata", &["json"]).pick_file() else {
            return Ok(None);
        };
        read_small_text(&file).map(Some)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn pick_output_file(suggested_name: String, folder: Option<String>) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut dialog = rfd::FileDialog::new().set_title("Save the finished video").add_filter("MP4 video", &["mp4"]).set_file_name(&suggested_name);
        if let Some(dir) = folder.filter(|d| std::path::Path::new(d).is_dir()) {
            dialog = dialog.set_directory(dir);
        }
        let Some(mut file) = dialog.save_file() else { return Ok(None) };
        if file.extension().map(|e| !e.eq_ignore_ascii_case("mp4")).unwrap_or(true) {
            file.set_extension("mp4");
        }
        Ok(Some(file.to_string_lossy().into_owned()))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Writes the chapter description beside the finished video. The path must end in .txt.
#[tauri::command]
fn write_text_file(path: String, contents: String) -> Result<(), String> {
    if !path.to_lowercase().ends_with(".txt") {
        return Err("Only .txt files can be written.".into());
    }
    std::fs::write(&path, contents).map_err(|e| format!("Could not write {path}: {e}"))
}

#[tauri::command]
fn reveal_in_folder(path: String) -> Result<(), String> {
    let file = std::path::Path::new(&path);
    if !file.exists() {
        return Err("That file no longer exists.".into());
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        Command::new("explorer.exe").creation_flags(0x08000000).arg(format!("/select,{}", file.display())).spawn().map_err(|e| e.to_string())?;
    }
    #[cfg(not(target_os = "windows"))]
    {
        let dir = file.parent().unwrap_or(file);
        open_external_url(&dir.to_string_lossy())?;
    }
    Ok(())
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct VideoEvent {
    job_id: String,
    /// "progress" | "done" | "error" | "cancelled"
    status: String,
    percent: f64,
    message: String,
    output: Option<String>,
    encoder: Option<String>,
    kept_sec: Option<f64>,
}

fn video_event(job_id: &str, status: &str, percent: f64, message: String) -> VideoEvent {
    VideoEvent { job_id: job_id.to_string(), status: status.to_string(), percent, message, output: None, encoder: None, kept_sec: None }
}

/// Starts a conversion or cut. Returns the job id at once; progress and the result arrive as
/// `desktop-video-progress` events. Only one job runs at a time.
#[tauri::command]
fn video_job_start(app: tauri::AppHandle, state: tauri::State<'_, video::VideoJobState>, request: video::VideoJobRequest) -> Result<String, String> {
    video::validate_request(&request)?;
    let (ffmpeg, _) = video::resolve_ffmpeg().ok_or("ffmpeg was not found. Reinstall the app, or set TRADEMATANGI_FFMPEG to an ffmpeg.exe path.")?;
    let control = Arc::new(video::JobControl::default());
    {
        let mut slot = state.0.lock().map_err(|_| "Video job state is locked".to_string())?;
        if slot.is_some() {
            return Err("A video job is already running.".into());
        }
        *slot = Some(control.clone());
    }
    let job_id = format!("{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0));
    let slot = state.0.clone();
    let id = job_id.clone();
    tauri::async_runtime::spawn_blocking(move || {
        // Work beside the output so a large temporary copy lands on the drive the user chose.
        let work_dir = std::path::Path::new(&request.output).parent().unwrap_or(std::path::Path::new(".")).join(format!(".trade-matangi-work-{id}"));
        let emit_app = app.clone();
        let emit_id = id.clone();
        let outcome = video::run_job(&ffmpeg, &request, &work_dir, &control, &mut |p| {
            let _ = emit_app.emit("desktop-video-progress", video_event(&emit_id, "progress", p.percent, p.message));
        });
        let event = match outcome {
            Ok(done) => {
                let mut e = video_event(&id, "done", 100.0, "Finished".into());
                e.output = Some(done.output);
                e.encoder = Some(done.encoder);
                e.kept_sec = Some(done.kept_sec);
                e
            }
            Err(video::RunError::Cancelled) => video_event(&id, "cancelled", 0.0, "Cancelled".into()),
            Err(video::RunError::Failed(message)) => video_event(&id, "error", 0.0, message),
        };
        if let Ok(mut guard) = slot.lock() {
            *guard = None;
        }
        let _ = app.emit("desktop-video-progress", event);
    });
    Ok(job_id)
}

#[tauri::command]
fn video_job_cancel(state: tauri::State<'_, video::VideoJobState>) -> Result<(), String> {
    if let Some(control) = state.0.lock().map_err(|_| "Video job state is locked".to_string())?.as_ref() {
        control.cancel();
    }
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(HostState::default())
        .manage(video::VideoJobState::default())
        .manage(youtube_upload::UploadState::default())
        .on_window_event(|window, event| {
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                // The Games window never outlives the main window (it would keep the app running with no way back).
                if let Some(games) = window.app_handle().get_webview_window("games") { let _ = games.destroy(); }
            }
            if window.label() == "main" && matches!(event, tauri::WindowEvent::CloseRequested { .. }) {
                if let Some(webview) = window.app_handle().get_webview_window(window.label()) { schedule_window_close(&webview, window.state::<HostState>().inner().clone()); }
            }
        })
        .invoke_handler(tauri::generate_handler![
            save_desktop_tokens,
            clear_desktop_tokens,
            desktop_login,
            desktop_google_login,
            desktop_connection_monitor_start,
            desktop_connection_monitor_snapshot,
            desktop_historical_page,
            desktop_catalogue,
            desktop_option_metadata,
            desktop_option_historical_page,
            desktop_chart_settings,
            save_desktop_chart_settings,
            desktop_replay_request,
            desktop_live_request,
            open_screen_window,
            ready_screen_window,
            cancel_screen_handoff,
            list_screen_windows,
            focus_main_window,
            finish_window_close,
            focus_screen_window,
            close_screen_window,
            desktop_drawing_request,
            desktop_settings_request,
            desktop_analysis_request,
            desktop_patterns_request,
            desktop_games_request,
            open_games_window,
            desktop_logout,
            queue_offline_mutation,
            pending_offline_mutations,
            acknowledge_offline_mutation,
            record_desktop_live_tick,
            record_desktop_live_ticks,
            desktop_live_ticks,
            clear_desktop_live_ticks,
            host_snapshot,
            desktop_stream_snapshot,
            record_desktop_renderer_diagnostic,
            start_desktop_stream,
            stop_desktop_stream,
            start_sse_subscription,
            ffmpeg_status,
            pick_recording,
            pick_meta_file,
            pick_output_file,
            write_text_file,
            reveal_in_folder,
            video_job_start,
            video_job_cancel,
            youtube_status,
            youtube_connect,
            youtube_disconnect,
            youtube_upload_start,
            youtube_upload_cancel,
            youtube_open_video,
            youtube_set_visibility,
            pick_mp4_file
        ])
        .run(tauri::generate_context!())
        .expect("tauri application error");
}

#[cfg(test)]
mod tests {
    #[test]
    fn swing_performance_is_read_only_in_native_analysis() {
        assert!(super::valid_analysis_path("performance/swing?portfolio_id=book", "GET"));
        for method in ["POST", "PUT", "PATCH", "DELETE"] {
            assert!(!super::valid_analysis_path("performance/swing", method));
        }
        assert!(!super::valid_analysis_path("performance/swing/extra", "GET"));
    }

    #[test]
    fn games_allowlist_is_exact_and_method_scoped() {
        let ok = [("GET", "state"), ("PUT", "state"), ("GET", "availability"), ("GET", "window?symbol=NIFTY&date=2026-10-01&start_sec=34200&duration_sec=300"), ("GET", "state?x=1")];
        for (method, path) in ok { assert!(super::valid_games_path(path, method), "{method} {path}"); }
        let bad = [
            ("POST", "state"), ("DELETE", "state"), ("PUT", "availability"), ("PUT", "window"), ("GET", ""), ("GET", "/state"), ("GET", "state/"),
            ("GET", "state/x"), ("GET", "states"), ("GET", "../analysis/sessions"), ("GET", "state/../x"), ("GET", "st%61te"), ("GET", "state#x"),
            ("GET", "state\\x"), ("GET", "./state"), ("GET", "trades"), ("GET", "orders"), ("PATCH", "state"), ("get", "state"),
            ("GET", "availability/x"), ("GET", "window/x"), ("GET", "?state"),
        ];
        for (method, path) in bad { assert!(!super::valid_games_path(path, method), "{method} {path}"); }
    }

    #[test]
    fn patterns_allowlist_is_exact_and_method_scoped() {
        let ok = [
            ("GET", "pattern/strategies"), ("GET", "pattern/charts?symbol=NIFTY"), ("GET", "pattern/chart/by-date?date=2026-10-01"),
            ("GET", "pattern/chart/abc-123"), ("POST", "pattern/chart"), ("PUT", "pattern/chart/abc_1"), ("DELETE", "pattern/chart/abc"),
            ("POST", "pattern/charts/bulk-delete"), ("GET", "pattern/ohlc/options?symbol=NIFTY"),
            ("GET", "chart-structures/types"), ("GET", "chart-structures/ohlc/NIFTY/2026-10-01"), ("PUT", "chart-structures/structure/s1"),
            ("GET", "fine-structures/flows"), ("POST", "fine-structures/search"), ("DELETE", "fine-structures/definition/d1"),
            ("GET", "fine-structures/ohlc-options/NIFTY/2026-10-01?right=CE"),
            ("GET", "data/symbols"), ("GET", "data/price-at?symbol=NIFTY"), ("GET", "data/options/find-strike-by-price?symbol=NIFTY"),
            ("GET", "pattern/traded?category=A&strategy=B"), ("GET", "pattern/traded/summary"), ("POST", "pattern/traded/save"),
            ("GET", "deep-dive/dives"), ("GET", "deep-dive/holidays"), ("GET", "deep-dive/dive?category=A&strategy=B"), ("GET", "deep-dive/stats?category=A"),
            ("GET", "deep-dive/stats/all"), ("PUT", "deep-dive/setup"), ("DELETE", "deep-dive/setup?date=2026-10-01"),
            ("PUT", "deep-dive/setup/tag-values"), ("POST", "deep-dive/setup/save-to-patterns"), ("POST", "deep-dive/setup/add"), ("POST", "deep-dive/tags"),
            ("POST", "deep-dive/tags/abc123/update"), ("POST", "deep-dive/tags/abc123/archive"), ("POST", "deep-dive/tags/abc123/restore"),
            ("GET", "deep-dive/practice/strategies"), ("GET", "deep-dive/practice/runs"), ("GET", "deep-dive/practice/evaluate?session_id=abc"),
            ("POST", "deep-dive/practice/pick"),
        ];
        for (method, path) in ok { assert!(super::valid_patterns_path(path, method), "{method} {path}"); }
        let bad = [
            ("DELETE", "pattern/strategies"), ("PUT", "pattern/chart"), ("POST", "pattern/chart/abc"), ("GET", "pattern/chart/"),
            ("GET", "pattern/chart/a/b"), ("GET", "pattern/chart/a%2Fb"), ("GET", "../analysis/sessions"), ("GET", "/pattern/strategies"),
            ("GET", "chart-structures/ohlc/NIFTY/2026-10-01/x"), ("GET", "chart-structures/ohlc/NIFTY/not-a-date"),
            ("GET", "data/historical"), ("POST", "data/symbols"), ("GET", "orders"), ("GET", "trading/orders"),
            ("GET", "pattern/chart/a\\b"), ("PATCH", "pattern/chart/abc"), ("GET", ""),
            ("POST", "pattern/traded"), ("PUT", "pattern/traded/save"), ("DELETE", "pattern/traded"), ("GET", "pattern/traded/save"), ("GET", "pattern/traded/summary/x"), ("POST", "pattern/traded/summary"),
            ("POST", "deep-dive/dives"), ("DELETE", "deep-dive/dive"), ("POST", "deep-dive/holidays"), ("GET", "deep-dive/holidays/x"), ("PUT", "deep-dive/tags"), ("GET", "deep-dive/setup"),
            ("POST", "deep-dive/setup"), ("GET", "deep-dive/stats/all/x"), ("POST", "deep-dive/tags/a/b/update"),
            ("POST", "deep-dive/tags/abc/delete"), ("POST", "deep-dive/tags//update"), ("GET", "deep-dive/tags"),
            ("POST", "deep-dive/practice/strategies"), ("POST", "deep-dive/practice/runs"), ("POST", "deep-dive/practice/evaluate"), ("GET", "deep-dive/practice/pick"),
            ("PUT", "deep-dive/practice/pick"), ("DELETE", "deep-dive/practice/runs"), ("GET", "deep-dive/practice"), ("GET", "deep-dive/practice/evaluate/x"),
            ("GET", "deep-dive/practice/strategies/x"), ("POST", "deep-dive/practice/pick/x"), ("GET", "deep-dive/setup/add"), ("PUT", "deep-dive/setup/add"), ("POST", "deep-dive/setup/add/x"),
        ];
        for (method, path) in bad { assert!(!super::valid_patterns_path(path, method), "{method} {path}"); }
    }

    use super::*;

    #[test]
    fn only_minute_granularity_is_forwarded_to_the_history_routes() {
        assert_eq!(minute_granularity(Some("minute".into())), Some("minute".into()));
        assert_eq!(minute_granularity(Some("second".into())), None);
        assert_eq!(minute_granularity(Some(String::new())), None);
        assert_eq!(minute_granularity(None), None);
    }

    #[test]
    fn snapshot_candle_route_is_read_only_and_exact() {
        assert!(valid_analysis_path("snapshots/event-id/candle?session_id=s&instrument=CE", "GET"));
        for method in ["POST", "DELETE", "PUT"] {
            assert!(!valid_analysis_path("snapshots/event-id/candle", method));
        }
        for path in ["snapshots/event-id", "snapshots/../candle", "snapshots/event-id/candle/extra", "snapshots/%2e%2e/candle"] {
            assert!(!valid_analysis_path(path, "GET"));
        }
    }

    #[test]
    fn deep_dive_stats_is_one_read_only_analysis_route() {
        assert!(valid_analysis_path("deep-dive/stats/all", "GET"));
        for method in ["POST", "DELETE", "PUT"] { assert!(!valid_analysis_path("deep-dive/stats/all", method), "{method}"); }
        for path in ["deep-dive/stats", "deep-dive/dives", "deep-dive/dive", "deep-dive/setup", "deep-dive/tags", "deep-dive/stats/all/x", "deep-dive/../labels"] {
            assert!(!valid_analysis_path(path, "GET"), "{path}");
        }
    }

    #[test]
    fn practice_review_and_runs_are_read_only_analysis_routes() {
        for path in ["deep-dive/practice/runs", "deep-dive/practice/evaluate", "deep-dive/practice/evaluate?session_id=abc"] {
            assert!(valid_analysis_path(path, "GET"), "{path}");
            for method in ["POST", "DELETE", "PUT"] { assert!(!valid_analysis_path(path, method), "{method} {path}"); }
        }
        for path in ["deep-dive/practice", "deep-dive/practice/pick", "deep-dive/practice/strategies", "deep-dive/practice/evaluate/x", "deep-dive/practice/runs/x", "deep-dive/practice/../labels"] {
            assert!(!valid_analysis_path(path, "GET"), "{path}");
        }
        assert!(!valid_analysis_path("deep-dive/practice/pick", "POST"));
    }

    #[test]
    fn pattern_name_registration_is_the_only_pattern_write() {
        for path in ["pattern/strategies", "pattern/categories"] {
            assert!(valid_analysis_path(path, "GET"));
            assert!(valid_analysis_path(path, "POST"));
            assert!(!valid_analysis_path(path, "DELETE"));
        }
        for path in ["pattern/chart", "pattern/chart/by-date", "pattern/ohlc/equity", "pattern/strategies/extra"] {
            assert!(!valid_analysis_path(path, "POST"));
        }
    }

    #[test]
    fn whatif_allows_get_post_and_delete_on_the_exact_path_and_a_read_only_range() {
        for method in ["GET", "POST", "DELETE"] {
            assert!(valid_analysis_path("whatif", method), "{method}");
        }
        assert!(valid_analysis_path("whatif?session_id=s1", "GET"));
        assert!(valid_analysis_path("whatif?session_id=s1&scenario_id=exit-at-close", "DELETE"));
        assert!(!valid_analysis_path("whatif", "PUT"));
        assert!(valid_analysis_path("whatif/range?start=2026-11-01&end=2026-11-30", "GET"));
        for method in ["POST", "DELETE", "PUT"] {
            assert!(!valid_analysis_path("whatif/range", method), "{method}");
        }
        for path in ["whatif/extra", "whatif/", "/whatif", "whatif/../labels", "what-if", "whatif%2Frange", "whatif/range/x"] {
            for method in ["GET", "POST", "DELETE"] {
                assert!(!valid_analysis_path(path, method), "{method} {path}");
            }
        }
    }

    #[test]
    fn day_score_is_read_only_on_the_exact_paths() {
        for path in ["day-score?date=2026-11-19", "day-scores?start=2026-11-01&end=2026-11-30&compute=true", "day-score", "day-scores"] {
            assert!(valid_analysis_path(path, "GET"), "GET {path}");
            for method in ["POST", "DELETE", "PUT"] {
                assert!(!valid_analysis_path(path, method), "{method} {path}");
            }
        }
        for path in ["day-score/", "day-score/x", "day-scores/x", "day-score/../labels", "dayscore"] {
            assert!(!valid_analysis_path(path, "GET"), "GET {path}");
        }
    }

    #[test]
    fn option_metadata_asks_for_the_trading_expiry_only_when_told_to() {
        let plain = option_metadata_query("NIFTY".into(), "2026-11-17".into(), None);
        assert_eq!(plain, vec![("symbol", "NIFTY".to_string()), ("as_of_date", "2026-11-17".to_string())]);
        let other = option_metadata_query("NIFTY".into(), "2026-11-17".into(), Some("browse".into()));
        assert_eq!(other, plain);
        let trading = option_metadata_query("NIFTY".into(), "2026-11-17".into(), Some("trading".into()));
        assert_eq!(trading.last(), Some(&("purpose", "trading".to_string())));
        assert_eq!(trading.len(), 3);
    }

    #[test]
    fn day_summary_is_read_only_on_the_exact_path() {
        for path in ["day-summary", "day-summary?start_date=2026-11-01&end_date=2026-11-30&session_type=real&symbol=NIFTY"] {
            assert!(valid_analysis_path(path, "GET"), "GET {path}");
            for method in ["POST", "DELETE", "PUT"] {
                assert!(!valid_analysis_path(path, method), "{method} {path}");
            }
        }
        for path in ["day-summary/", "day-summary/x", "day-summary/../labels", "daysummary", "day-summaries"] {
            assert!(!valid_analysis_path(path, "GET"), "GET {path}");
        }
    }

    #[test]
    fn review_themes_allow_the_exact_paths_with_get_and_post_only() {
        assert!(valid_analysis_path("review/themes?include_archived=true", "GET"));
        for path in ["review/card?date=2026-12-01&mode=paper&symbol=NIFTY", "review/cards?start_date=2026-12-01", "review/items?themes=a,b&match=all", "review/days?themes=a&match=any&mode=paper"] {
            assert!(valid_analysis_path(path, "GET"), "GET {path}");
            for method in ["POST", "DELETE", "PUT"] {
                assert!(!valid_analysis_path(path, method), "{method} {path}");
            }
        }
        for path in ["review/themes", "review/themes/rename", "review/themes/archive", "review/themes/restore", "review/day", "review/trades"] {
            assert!(valid_analysis_path(path, "POST"), "POST {path}");
            assert!(!valid_analysis_path(path, "DELETE"), "DELETE {path}");
            assert!(!valid_analysis_path(path, "PUT"), "PUT {path}");
        }
        for path in ["review", "review/", "review/themes/x", "review/themes/", "review/day/", "review/../labels", "review%2Fthemes", "reviews/days", "review/themes/rename/x"] {
            assert!(!valid_analysis_path(path, "GET"), "GET {path}");
            assert!(!valid_analysis_path(path, "POST"), "POST {path}");
        }
        for path in ["review/day", "review/trades", "review/themes/rename", "review/themes/archive", "review/themes/restore", "review/card", "review/cards", "review/items", "review/days"] {
            assert!(!valid_analysis_path(path, "DELETE"), "DELETE {path}");
        }
        for path in ["review/day", "review/trades", "review/themes/rename", "review/themes/archive", "review/themes/restore"] {
            assert!(!valid_analysis_path(path, "GET"), "GET {path}");
        }
    }

    #[test]
    fn playbook_allows_the_exact_paths_with_the_right_methods_only() {
        assert!(valid_analysis_path("playbook?include_practice=true", "GET"));
        assert!(valid_analysis_path("playbook/strategy?category=A&strategy=B&session_types=real,paper", "GET"));
        for path in ["playbook", "playbook/notes"] {
            assert!(valid_analysis_path(path, "POST"), "POST {path}");
            assert!(!valid_analysis_path(path, "PUT"), "PUT {path}");
        }
        assert!(valid_analysis_path("playbook?category=A&strategy=B", "DELETE"));
        for (path, method) in [("playbook/notes", "GET"), ("playbook/notes", "DELETE"), ("playbook/strategy", "POST"), ("playbook/strategy", "DELETE"), ("playbook", "PUT")] {
            assert!(!valid_analysis_path(path, method), "{method} {path}");
        }
        for path in ["playbook/", "playbook/extra", "playbook/strategy/x", "playbook/../labels", "playbook%2Fnotes", "playbooks", "playbook/notes/x"] {
            for method in ["GET", "POST", "DELETE"] {
                assert!(!valid_analysis_path(path, method), "{method} {path}");
            }
        }
    }

    #[test]
    fn day_notes_allow_the_exact_paths_with_post_for_every_write() {
        assert!(valid_analysis_path("day-notes?date=2026-11-19", "GET"));
        assert!(valid_analysis_path("day-notes", "POST"));
        for method in ["GET", "POST", "DELETE"] {
            assert!(valid_analysis_path("day-notes/todos", method), "{method}");
        }
        assert!(valid_analysis_path("day-notes/todos?todo_id=abc&date=2026-11-19", "DELETE"));
        assert!(valid_analysis_path("day-notes/todos/status", "POST"));
        for (path, method) in [("day-notes", "DELETE"), ("day-notes", "PUT"), ("day-notes/todos/status", "GET"), ("day-notes/todos/status", "DELETE"), ("day-notes/todos", "PUT")] {
            assert!(!valid_analysis_path(path, method), "{method} {path}");
        }
        for path in ["day-notes/", "day-notes/extra", "day-notes/todos/x", "day-notes/../labels", "day-notes%2Ftodos", "daynotes"] {
            for method in ["GET", "POST", "DELETE"] {
                assert!(!valid_analysis_path(path, method), "{method} {path}");
            }
        }
    }

    #[test]
    fn video_links_allow_only_get_post_and_delete_on_the_exact_path() {
        for method in ["GET", "POST", "DELETE"] {
            assert!(valid_analysis_path("video-links", method), "{method}");
        }
        assert!(valid_analysis_path("video-links?session_id=s1", "GET"));
        assert!(valid_analysis_path("video-links?session_id=s1&video_id=dQw4w9WgXcQ", "DELETE"));
        assert!(!valid_analysis_path("video-links", "PUT"));
        // The user's own list is read-only.
        assert!(valid_analysis_path("video-links/mine", "GET"));
        for method in ["POST", "DELETE", "PUT"] {
            assert!(!valid_analysis_path("video-links/mine", method), "{method}");
        }
        for path in ["video-links/extra", "video-links/", "/video-links", "video-links/../labels", "video-link", "video-links%2Fx"] {
            for method in ["GET", "POST", "DELETE"] {
                assert!(!valid_analysis_path(path, method), "{method} {path}");
            }
        }
    }

    #[test]
    fn behavior_routes_are_exact_and_only_post_or_get() {
        for path in ["behavior/questions", "behavior/marks"] {
            assert!(valid_analysis_path(path, "GET"));
            assert!(valid_analysis_path(path, "POST"));
            assert!(!valid_analysis_path(path, "DELETE"));
            assert!(!valid_analysis_path(path, "PUT"));
        }
        assert!(valid_analysis_path("behavior/stats?symbol=NIFTY", "GET"));
        assert!(valid_analysis_path("behavior/habit-ledger?start_date=2026-10-01&symbol=NIFTY", "GET"));
        for method in ["POST", "PUT", "DELETE"] {
            assert!(!valid_analysis_path("behavior/habit-ledger", method));
        }
        assert!(!valid_analysis_path("behavior/habit-ledger/extra", "GET"));
        assert!(valid_analysis_path("behavior/marks/by-question?question_id=abc", "GET"));
        assert!(!valid_analysis_path("behavior/stats", "POST"));
        for action in ["update", "archive", "restore"] {
            assert!(valid_analysis_path(&format!("behavior/questions/abc123-_X/{action}"), "POST"));
            assert!(!valid_analysis_path(&format!("behavior/questions/abc123/{action}"), "GET"));
        }
        for path in ["behavior/questions/abc/delete", "behavior/questions//archive", "behavior/questions/a%2Fb/archive", "behavior/questions/../archive", "behavior/questions/abc/archive/extra", "behavior/other", "behavior/marks/extra", "behavior/stats/extra"] {
            assert!(!valid_analysis_path(path, "POST"), "{path}");
            assert!(!valid_analysis_path(path, "GET"), "{path}");
        }
    }

    #[test]
    fn real_fee_metadata_routes_are_exact_and_do_not_allow_trading_writes() {
        for method in ["GET", "POST", "DELETE"] {
            assert!(valid_analysis_path("performance/real-fees?date=2026-10-09", method));
            assert!(!valid_analysis_path("performance/real-fees/extra", method));
            assert!(!valid_analysis_path("performance/../orders", method));
            assert!(!valid_analysis_path("orders", method));
        }
        assert!(!valid_analysis_path("performance/real-fees", "PUT"));
        assert!(!valid_analysis_path("performance/cycles", "POST"));
    }


    #[test]
    fn google_authorize_url_contains_required_oauth_parameters() {
        let url = google_authorize_url(
            "desktop-client-id.apps.googleusercontent.com",
            "http://127.0.0.1:8765/oauth/callback",
            "challenge/with+reserved=",
            "state&value",
        );

        assert!(url.starts_with("https://accounts.google.com/o/oauth2/v2/auth?"));
        assert!(url.contains("client_id=desktop-client-id.apps.googleusercontent.com"));
        assert!(url.contains("redirect_uri=http%3A%2F%2F127.0.0.1%3A8765%2Foauth%2Fcallback"));
        assert!(url.contains("response_type=code"));
        assert!(url.contains("scope=openid%20email%20profile"));
        assert!(url.contains("code_challenge=challenge%2Fwith%2Breserved%3D"));
        assert!(url.contains("code_challenge_method=S256"));
        assert!(url.contains("state=state%26value"));
    }

    #[test]
    fn google_token_form_omits_empty_client_secret() {
        let form = google_token_form(
            "desktop-client-id",
            None,
            "authorization-code",
            "pkce-verifier",
            "http://127.0.0.1:8765/oauth/callback",
        );

        assert!(form.contains(&("client_id", "desktop-client-id")));
        assert!(form.contains(&("code", "authorization-code")));
        assert!(form.contains(&("code_verifier", "pkce-verifier")));
        assert!(form.contains(&("grant_type", "authorization_code")));
        assert!(form.contains(&("redirect_uri", "http://127.0.0.1:8765/oauth/callback")));
        assert!(!form.iter().any(|(key, _)| *key == "client_secret"));
    }

    #[test]
    fn google_token_form_includes_configured_client_secret() {
        let form = google_token_form(
            "desktop-client-id",
            Some("desktop-secret"),
            "authorization-code",
            "pkce-verifier",
            "http://127.0.0.1:8765/oauth/callback",
        );

        assert!(form.contains(&("client_secret", "desktop-secret")));
    }

    #[test]
    fn google_token_error_uses_google_json_detail() {
        let message = google_token_error(
            reqwest::StatusCode::BAD_REQUEST,
            r#"{"error":"invalid_request","error_description":"client_secret is missing"}"#,
        );

        assert_eq!(
            message,
            "Google token exchange failed: invalid_request - client_secret is missing"
        );
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_url_launcher_passes_oauth_url_as_single_argument() {
        let oauth_url = "https://accounts.google.com/o/oauth2/v2/auth?client_id=id&redirect_uri=http%3A%2F%2F127.0.0.1%3A8765%2Foauth%2Fcallback&response_type=code";
        let (program, args) = windows_url_launcher(oauth_url);

        assert_eq!(program, "rundll32.exe");
        assert_eq!(args, vec!["url.dll,FileProtocolHandler", oauth_url]);
    }

    #[test]
    fn fake_sse_updates_host_state_without_a_webview_listener() {
        let host = HostState::default();
        host.record(1, "first".into());
        host.record(2, "second".into());
        host.record(1, "stale".into());
        let state = host.0.lock().unwrap();
        assert_eq!(state.last_event_id, 2);
        assert_eq!(state.latest_payload, "second");
    }

    #[test]
    fn sse_parser_reads_event_name_and_multiline_data() {
        let (id, event, data) = parse_sse_frame("id: 42\nevent: candle\ndata: {\"a\":1}\ndata: {\"b\":2}");

        assert_eq!(id, Some(42));
        assert_eq!(event.as_deref(), Some("candle"));
        assert_eq!(data.as_deref(), Some("{\"a\":1}\n{\"b\":2}"));
    }

    #[test]
    fn desktop_live_tick_cache_updates_duplicate_second_in_place() {
        let connection = rusqlite::Connection::open_in_memory().unwrap();
        ensure_cache_schema(&connection).unwrap();
        record_desktop_live_tick_in_connection(
            &connection,
            "stream-1".into(),
            "instrument-1".into(),
            DesktopLiveTick {
                timestamp: 100,
                open: 1.0,
                high: 2.0,
                low: 0.5,
                close: 1.5,
                volume: None,
            },
        )
        .unwrap();
        record_desktop_live_tick_in_connection(
            &connection,
            "stream-1".into(),
            "instrument-1".into(),
            DesktopLiveTick {
                timestamp: 100,
                open: 1.0,
                high: 3.0,
                low: 0.25,
                close: 2.5,
                volume: Some(10.0),
            },
        )
        .unwrap();

        let ticks = desktop_live_ticks_in_connection(
            &connection,
            "stream-1".into(),
            "instrument-1".into(),
            Some(90),
        )
        .unwrap();

        assert_eq!(ticks.len(), 1);
        assert_eq!(ticks[0].timestamp, 100);
        assert_eq!(ticks[0].high, 3.0);
        assert_eq!(ticks[0].low, 0.25);
        assert_eq!(ticks[0].close, 2.5);
        assert_eq!(ticks[0].volume, Some(10.0));
        assert!(desktop_live_ticks_in_connection(
            &connection,
            "stream-1".into(),
            "instrument-1".into(),
            Some(101),
        )
        .unwrap()
        .is_empty());
    }

    #[test]
    fn desktop_live_tick_batch_upsert_keeps_each_second_once() {
        let connection = rusqlite::Connection::open_in_memory().unwrap();
        ensure_cache_schema(&connection).unwrap();
        record_desktop_live_ticks_in_connection(
            &connection,
            "stream-1".into(),
            "instrument-1".into(),
            vec![
                DesktopLiveTick { timestamp: 100, open: 1.0, high: 2.0, low: 0.5, close: 1.5, volume: None },
                DesktopLiveTick { timestamp: 101, open: 2.0, high: 3.0, low: 1.5, close: 2.5, volume: None },
                DesktopLiveTick { timestamp: 100, open: 1.0, high: 4.0, low: 0.5, close: 3.5, volume: None },
            ],
        )
        .unwrap();

        let ticks = desktop_live_ticks_in_connection(&connection, "stream-1".into(), "instrument-1".into(), None).unwrap();
        assert_eq!(ticks.len(), 2);
        assert_eq!(ticks[0].high, 4.0);
        assert_eq!(ticks[0].close, 3.5);
    }
}

#[cfg(test)]
mod connection_monitor_tests {
    use super::*;

    #[test]
    fn monitor_is_shared_and_url_change_invalidates_old_results() {
        let host = HostState::default();
        let (start, changed, _) = host.configure_monitor("http://first".into());
        assert!(start && changed);
        let (start, changed, _) = host.configure_monitor("http://first".into());
        assert!(!start && !changed);
        let old_generation = host.0.lock().unwrap().monitor_generation;
        let _ = host.set_connection("connected");
        let (start, changed, _) = host.configure_monitor("http://second".into());
        assert!(!start && changed);
        assert!(host.record_probe_result(old_generation, "connected").is_none());
        assert_eq!(host.connection_snapshot().connection, "reconnecting");
    }

    #[test]
    fn connected_state_needs_two_failures_and_recovers_on_success() {
        let host = HostState::default();
        host.configure_monitor("http://server".into());
        let generation = host.0.lock().unwrap().monitor_generation;
        host.set_connection("connected");
        assert!(host.record_probe_result(generation, "offline").is_none());
        assert_eq!(host.connection_snapshot().connection, "connected");
        assert_eq!(host.record_probe_result(generation, "offline").unwrap().connection, "offline");
        assert_eq!(host.record_probe_result(generation, "connected").unwrap().connection, "connected");
        assert_eq!(host.record_probe_result(generation, "authentication_required").unwrap().connection, "authentication_required");
    }
}

#[cfg(test)]
mod screen_window_tests {
    use super::*;
    #[test]
    fn trading_wakeups_exclude_quote_ticks_and_chart_only_streams() {
        let tick = serde_json::json!({"type": "tick"});
        let fill = serde_json::json!({"type": "order_filled"});
        assert!(!trading_event_wakes_renderer("paper:one:session", &tick));
        assert!(!trading_event_wakes_renderer("replay:one:run", &fill));
        assert!(trading_event_wakes_renderer("paper:one:session", &fill));
        for event in ["order_cancelled", "order_placed", "order_updated", "order_converted", "strategy_completed", "session_ended", "bar_paused"] {
            assert!(trading_event_wakes_renderer("paper:one:session", &serde_json::json!({"type": event})));
        }
        assert!(trading_event_wakes_renderer("paper:one:session", &serde_json::json!({"session": {"session_id": "session"}})));
    }

    #[test]
    fn replay_snapshots_wake_the_renderer_independently_of_trading_changes() {
        assert!(replay_event_wakes_renderer("replay:linked-pe:run"));
        assert!(replay_event_wakes_renderer("replay:primary-ce:run"));
        assert!(!replay_event_wakes_renderer("paper:linked-pe:session"));
        assert!(!replay_event_wakes_renderer("browse-live:screen:stream"));
    }

    fn opening(host: &HostState, id: &str, token: &str) {
        host.0.lock().unwrap().screen_windows.insert(id.into(), ScreenWindowState { token: token.into(), ready: false });
    }
    #[test]
    fn day_and_swing_streams_keep_independent_buffers_and_cleanup() {
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let _guard = runtime.enter();
        let host = HostState::default();
        let day = tokio::spawn(std::future::pending::<()>());
        let swing = tokio::spawn(std::future::pending::<()>());
        let chart = tokio::spawn(std::future::pending::<()>());
        let day_key = "paper:day:session";
        let swing_key = "swing:swing-primary:portfolio/events";
        let chart_key = "swing:swing-primary:portfolio/charts/watch/viewer/events";
        host.start_stream(day_key, day.abort_handle(), "main").unwrap();
        host.start_stream(swing_key, swing.abort_handle(), "main").unwrap();
        host.start_stream(chart_key, chart.abort_handle(), "main").unwrap();
        host.record_stream(day_key, 1, serde_json::json!({"type":"tick", "close":100}));
        host.record_stream(swing_key, 0, serde_json::json!({"type":"portfolio_snapshot", "pnl":20}));
        host.record_stream(chart_key, 0, serde_json::json!({"type":"chart_quotes"}));
        assert_eq!(host.stream_snapshot(day_key, "main").unwrap().latest_payload["close"], 100);
        assert_eq!(host.stream_snapshot(swing_key, "main").unwrap().latest_payload["pnl"], 20);
        host.stop_stream(swing_key, "main");
        host.stop_stream(chart_key, "main");
        host.record_stream(day_key, 2, serde_json::json!({"type":"tick", "close":110}));
        assert_eq!(host.stream_snapshot(day_key, "main").unwrap().last_event_id, 2);
        assert_eq!(host.stream_snapshot(day_key, "main").unwrap().latest_payload["close"], 110);
        assert!(!host.0.lock().unwrap().streams.contains_key(swing_key));
        host.stop_stream(day_key, "main");
    }
    #[test]
    fn stream_reports_buffer_loss_once_for_snapshot_recovery() {
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let _guard = runtime.enter();
        let host = HostState::default();
        let task = tokio::spawn(std::future::pending::<()>());
        host.start_stream("paper:one:session", task.abort_handle(), "main").unwrap();
        for id in 1..=1025 {
            host.record_stream("paper:one:session", id, serde_json::json!({"type": "tick", "event_id": id}));
        }
        assert!(host.stream_snapshot("paper:one:session", "main").unwrap().events_dropped);
        assert!(!host.stream_snapshot("paper:one:session", "main").unwrap().events_dropped);
        task.abort();
    }
    #[test]
    fn child_existence_does_not_transfer_stream_ownership() {
        let host = HostState::default();
        opening(&host, "two", "attempt");
        assert!(host.owns_stream("main", "replay:two:run"));
        assert!(!host.owns_stream("screen:two", "replay:two:run"));
        host.acknowledge_screen("two", "attempt", "screen:two").unwrap();
        assert!(!host.owns_stream("main", "replay:two:run"));
        assert!(host.owns_stream("screen:two", "replay:two:run"));
        assert!(host.owns_stream("main", "browse-live:one:live"));
    }
    #[test]
    fn wrong_window_and_late_ready_are_rejected() {
        let host = HostState::default();
        opening(&host, "two", "new");
        assert!(host.acknowledge_screen("two", "old", "screen:two").is_err());
        assert!(host.acknowledge_screen("two", "new", "main").is_err());
        assert!(host.acknowledge_screen("two", "new", "screen:one").is_err());
        host.release_screen("two", "new");
        assert!(host.acknowledge_screen("two", "new", "screen:two").is_err());
        assert!(host.owns_stream("main", "replay:two:run"));
    }
    #[test]
    fn obsolete_close_cannot_release_new_window() {
        let host = HostState::default();
        opening(&host, "two", "new");
        host.acknowledge_screen("two", "new", "screen:two").unwrap();
        host.release_screen("two", "old");
        assert!(host.owns_stream("screen:two", "replay:two:run"));
    }
    #[test]
    fn child_close_aborts_only_its_streams() {
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let _guard = runtime.enter();
        let host = HostState::default();
        opening(&host, "two", "new");
        host.acknowledge_screen("two", "new", "screen:two").unwrap();
        let first = tokio::spawn(std::future::pending::<()>());
        let second = tokio::spawn(std::future::pending::<()>());
        host.start_stream("browse-live:one:live", first.abort_handle(), "main").unwrap();
        host.start_stream("replay:two:run", second.abort_handle(), "screen:two").unwrap();
        host.stop_stream("replay:two:run", "main");
        assert!(host.stream_snapshot("replay:two:run", "main").is_err());
        assert!(host.0.lock().unwrap().streams.contains_key("replay:two:run"));
        host.release_screen("two", "new");
        let state = host.0.lock().unwrap();
        assert!(state.streams.contains_key("browse-live:one:live"));
        assert!(!state.streams.contains_key("replay:two:run"));
        drop(state);
        first.abort();
    }
}
