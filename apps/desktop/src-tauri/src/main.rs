// Hide the console window on Windows release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

//! Desktop shell. All traffic to the server goes through Rust (pinned certificate). Tokens stay
//! here, never in the web view. The UI talks to these commands through src/adapters/tauri.ts.
//! Several windows (05/12/2026) share this one session: the tokens are kept once, here.

use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use server_link::socket::{SocketEnd, SocketEvent};
use server_link::{Health, LinkError, Probe, Reply, Server};
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use tokio::sync::Mutex;

const CLIENT_VERSION: &str = env!("CARGO_PKG_VERSION");
const EVENT_CHANGED: &str = "alyassir://changed";
const EVENT_LINK: &str = "alyassir://link";
const EVENT_SESSION_ENDED: &str = "alyassir://session-ended";
/// Told to every window when one of them signs out (not an error).
const SIGNED_OUT: &str = "SIGNED_OUT";
/// The title of every window: the program's name.
const WINDOW_TITLE: &str = "وكالتي";
/// Extra windows are named view-1, view-2... (see capabilities/default.json).
static NEXT_WINDOW: AtomicU32 = AtomicU32::new(1);

/// The confirmed server, saved on this computer (SPEC 6.2).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SavedServer {
    url: String,
    fingerprint: String,
    /// The other addresses of the same server (absent in the files of the versions before 1.0.0).
    #[serde(default)]
    addresses: Vec<String>,
}

/// The last search of the server at its other addresses, and whether it answered. Its lock also keeps one
/// writer at a time for the saved file.
#[derive(Default)]
struct Finder(Mutex<Option<(Instant, bool)>>);

/// Many requests fail together when the server stops: they share one search.
const SEARCH_AGAIN_AFTER: Duration = Duration::from_secs(10);

struct Tokens {
    access: String,
    refresh: String,
    access_valid_until: Instant,
}

#[derive(Default)]
struct Session {
    server: Option<Server>,
    tokens: Option<Tokens>,
    socket: Option<tauri::async_runtime::JoinHandle<()>>,
}

type Shared = Arc<Mutex<Session>>;

fn config_file(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("server.json"))
}

fn load(app: &AppHandle) -> Option<SavedServer> {
    let text = fs::read_to_string(config_file(app).ok()?).ok()?;
    serde_json::from_str(&text).ok()
}

/// Written beside, then renamed: a power cut never leaves half a file.
fn store(app: &AppHandle, saved: &SavedServer) -> Result<(), String> {
    let file = config_file(app)?;
    let json = serde_json::to_string_pretty(saved).map_err(|e| e.to_string())?;
    let beside = file.with_extension("json.new");
    fs::write(&beside, json).map_err(|e| e.to_string())?;
    fs::rename(&beside, &file).map_err(|e| e.to_string())
}

fn device_name() -> String {
    std::env::var("COMPUTERNAME").or_else(|_| std::env::var("HOSTNAME")).unwrap_or_else(|_| "unknown".into())
}

fn headers(access: Option<&str>, user_active: bool) -> Vec<(String, String)> {
    let mut h = vec![
        ("x-alyassir-client-version".into(), CLIENT_VERSION.into()),
        ("x-alyassir-device".into(), device_name()),
        ("x-alyassir-user-active".into(), if user_active { "1" } else { "0" }.into()),
    ];
    if let Some(token) = access {
        h.push(("authorization".into(), format!("Bearer {token}")));
    }
    h
}

/// Network problems become the same { code } shape as API errors, for the UI.
fn link_error(e: LinkError) -> Value {
    match e {
        LinkError::FingerprintMismatch { seen } => json!({ "code": "FINGERPRINT_MISMATCH", "seen": seen }),
        LinkError::Unreachable { .. } => json!({ "code": "NETWORK" }),
        _ => json!({ "code": "NETWORK" }),
    }
}

fn tokens_from(body: &Value) -> Option<Tokens> {
    let access = body.get("accessToken")?.as_str()?.to_string();
    let refresh = body.get("refreshToken")?.as_str()?.to_string();
    let secs = body.get("accessTokenExpiresIn").and_then(|v| v.as_u64()).unwrap_or(900);
    // Refresh a little before the server would refuse the token.
    let valid = Duration::from_secs(secs.saturating_sub(60).max(30));
    Some(Tokens { access, refresh, access_valid_until: Instant::now() + valid })
}

fn server_for(app: &AppHandle) -> Result<Server, Value> {
    let saved = load(app).ok_or_else(|| json!({ "code": "NETWORK" }))?;
    Server::new(&saved.url, &saved.fingerprint).map_err(link_error)
}

/// The server does not answer at the address in use. A new router may have given it another number: the same
/// server, known by its certificate, is looked for at its other addresses (owner decision 01/01/2027).
/// True = it answers now, and the saved file and the session use the address that works.
async fn relocate(app: &AppHandle, shared: &Shared, failed: &Server) -> bool {
    if failed.is_local() {
        return false;
    }
    let finder = app.state::<Finder>();
    let mut last = finder.0.lock().await;
    let Some(mut saved) = load(app) else { return false };
    let Ok(mut server) = Server::new(&saved.url, &saved.fingerprint) else { return false };
    // Another server was chosen in the meantime: nothing of this session goes there.
    if server.fingerprint() != failed.fingerprint() {
        return false;
    }
    // Otherwise another request has just found the new address.
    if server.base() == failed.base() {
        if let Some((at, answered)) = *last {
            if at.elapsed() < SEARCH_AGAIN_AFTER {
                return answered;
            }
        }
        let known = server_link::merge_addresses(&saved.url, &[], &saved.addresses);
        let found = if known.len() > 1 { server_link::find(&known, &saved.fingerprint).await } else { None };
        *last = Some((Instant::now(), found.is_some()));
        let Some(url) = found else { return false };
        if url != server.base().as_str() {
            let Ok(moved) = Server::new(&url, &saved.fingerprint) else { return false };
            server = moved;
            saved.url = url;
            saved.addresses = known;
            let _ = store(app, &saved);
        }
    }
    let mut session = shared.lock().await;
    if session.server.as_ref().is_some_and(|s| s.fingerprint() == server.fingerprint()) {
        session.server = Some(server);
    }
    true
}

async fn relocate_session(app: &AppHandle, shared: &Shared) -> bool {
    let current = shared.lock().await.server.clone();
    match current {
        Some(server) => relocate(app, shared, &server).await,
        None => false,
    }
}

/// Remembers every address of the server, for the day one of them changes.
async fn learn_addresses(app: AppHandle, server: Server, access: String) {
    let Ok(reply) = server.send("GET", "/api/system/addresses", None, &headers(Some(&access), false)).await else { return };
    let Some(urls) = reply.body.get("urls").and_then(|u| u.as_array()).filter(|_| reply.status == 200) else { return };
    let given: Vec<String> = urls.iter().filter_map(|u| u.as_str().map(String::from)).collect();
    let finder = app.state::<Finder>();
    let _one_writer = finder.0.lock().await;
    let Some(mut saved) = load(&app) else { return };
    if server_link::parse_fingerprint(&saved.fingerprint).as_deref() != Some(server.fingerprint()) {
        return;
    }
    let addresses = server_link::merge_addresses(&saved.url, &given, &saved.addresses);
    if addresses != saved.addresses {
        saved.addresses = addresses;
        let _ = store(&app, &saved);
    }
}

/// A request without a session (sign-in, recovery). When it never left, it goes again to the address found.
async fn send_signed_out(app: &AppHandle, shared: &Shared, path: &str, body: &Value) -> Result<(Server, Reply), Value> {
    let server = server_for(app)?;
    let error = match server.send("POST", path, Some(body), &headers(None, true)).await {
        Ok(reply) => return Ok((server, reply)),
        Err(e) => e,
    };
    let never_left = matches!(error, LinkError::Unreachable { sent: false, .. });
    if !never_left || !relocate(app, shared, &server).await {
        return Err(link_error(error));
    }
    let server = server_for(app)?;
    let reply = server.send("POST", path, Some(body), &headers(None, true)).await.map_err(link_error)?;
    Ok((server, reply))
}

/// Opens a WhatsApp link (SPEC 18.4: a wa.me link only, nothing is sent by the program) in the
/// default browser. Only https://wa.me/<digits>?text=<encoded> is accepted.
#[tauri::command]
fn open_whatsapp(url: String) -> Result<(), String> {
    let rest = url.strip_prefix("https://wa.me/").ok_or("not a wa.me link")?;
    let (number, query) = rest.split_once('?').unwrap_or((rest, ""));
    let safe_query = query.chars().all(|c| c.is_ascii_alphanumeric() || "%=&-_.~".contains(c));
    if number.is_empty() || !number.chars().all(|c| c.is_ascii_digit()) || !safe_query {
        return Err("not a wa.me link".into());
    }
    #[cfg(target_os = "windows")]
    let result = std::process::Command::new("rundll32").args(["url.dll,FileProtocolHandler", &url]).spawn();
    #[cfg(target_os = "macos")]
    let result = std::process::Command::new("open").arg(&url).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let result = std::process::Command::new("xdg-open").arg(&url).spawn();
    result.map(|_| ()).map_err(|e| e.to_string())
}

/// Saves a report file (Excel) in the Downloads folder of the computer and returns its full path.
/// Only plain file names ending in .xlsx; an existing file is never replaced (a number is added).
#[tauri::command]
fn save_download(app: AppHandle, file_name: String, data: Vec<u8>) -> Result<String, String> {
    let safe = !file_name.is_empty()
        && file_name.len() <= 100
        && file_name.ends_with(".xlsx")
        && file_name.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
        && !file_name.starts_with('.');
    if !safe {
        return Err("invalid file name".into());
    }
    let dir = app.path().download_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let stem = file_name.trim_end_matches(".xlsx");
    let mut path = dir.join(&file_name);
    let mut n = 1;
    while path.exists() {
        path = dir.join(format!("{stem} ({n}).xlsx"));
        n += 1;
    }
    fs::write(&path, data).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

#[tauri::command]
async fn probe_server(address: String) -> Result<Probe, LinkError> {
    server_link::probe(&address).await
}

#[tauri::command]
async fn check_server(app: AppHandle, state: State<'_, Shared>) -> Result<Health, LinkError> {
    let saved = load(&app).ok_or(LinkError::InvalidAddress)?;
    let health = server_link::check(&saved.url, &saved.fingerprint).await;
    if !matches!(health, Err(LinkError::Unreachable { .. })) {
        return health;
    }
    let server = Server::new(&saved.url, &saved.fingerprint)?;
    if !relocate(&app, state.inner(), &server).await {
        return health;
    }
    let saved = load(&app).ok_or(LinkError::InvalidAddress)?;
    server_link::check(&saved.url, &saved.fingerprint).await
}

#[tauri::command]
fn load_server(app: AppHandle) -> Option<SavedServer> {
    load(&app)
}

#[tauri::command]
fn save_server(app: AppHandle, url: String, fingerprint: String) -> Result<(), String> {
    server_link::normalize_address(&url).map_err(|e| e.to_string())?;
    let confirmed = server_link::parse_fingerprint(&fingerprint).ok_or("invalid fingerprint")?;
    // The same server typed again keeps its other addresses; another server starts with its own.
    let addresses = match load(&app) {
        Some(old) if server_link::parse_fingerprint(&old.fingerprint) == Some(confirmed) => server_link::merge_addresses(&url, &[], &old.addresses),
        _ => Vec::new(),
    };
    store(&app, &SavedServer { url, fingerprint, addresses })
}

#[tauri::command]
async fn api_login(app: AppHandle, state: State<'_, Shared>, username: String, password: String) -> Result<Value, Value> {
    let body = json!({ "username": username, "password": password });
    let (server, reply) = send_signed_out(&app, state.inner(), "/api/auth/login", &body).await?;
    if reply.status != 200 {
        return Err(reply.body);
    }
    let tokens = tokens_from(&reply.body).ok_or_else(|| json!({ "code": "INTERNAL" }))?;
    let mut session = state.lock().await;
    if let Some(old) = session.socket.take() {
        old.abort();
    }
    session.server = Some(server);
    session.tokens = Some(tokens);
    session.socket = Some(spawn_socket(app.clone(), state.inner().clone()));
    let mut body = reply.body;
    // Tokens stay in Rust.
    if let Some(obj) = body.as_object_mut() {
        obj.remove("accessToken");
        obj.remove("refreshToken");
    }
    Ok(body)
}

/// Phase 8A: "I forgot the manager's password" on the sign-in screen (no session yet).
/// Only this one public route; the new recovery code is returned to be shown once.
#[tauri::command]
async fn api_recover(app: AppHandle, state: State<'_, Shared>, username: String, code: String, new_password: String) -> Result<Value, Value> {
    let body = json!({ "username": username, "code": code, "newPassword": new_password });
    let (_, reply) = send_signed_out(&app, state.inner(), "/api/auth/recover", &body).await?;
    if reply.status != 200 {
        return Err(reply.body);
    }
    Ok(reply.body)
}

async fn end_session(app: &AppHandle, shared: &Shared, code: &str) {
    let mut session = shared.lock().await;
    session.tokens = None;
    if let Some(task) = session.socket.take() {
        task.abort();
    }
    let _ = app.emit(EVENT_SESSION_ENDED, json!({ "code": code }));
}

#[tauri::command]
async fn api_logout(app: AppHandle, state: State<'_, Shared>) -> Result<(), Value> {
    let (server, access) = {
        let mut session = state.lock().await;
        if let Some(task) = session.socket.take() {
            task.abort();
        }
        let access = session.tokens.take().map(|t| t.access);
        (session.server.clone(), access)
    };
    if let (Some(server), Some(access)) = (server, access) {
        let _ = server.send("POST", "/api/auth/logout", None, &headers(Some(&access), true)).await;
    }
    // The other windows close (or show the sign-in screen, for the first one).
    let _ = app.emit(EVENT_SESSION_ENDED, json!({ "code": SIGNED_OUT }));
    Ok(())
}

/// True when someone is signed in: a new window then takes this session instead of asking again.
#[tauri::command]
async fn has_session(state: State<'_, Shared>) -> Result<bool, ()> {
    Ok(state.lock().await.tokens.is_some())
}

/// Letters kept as they are in the window's address; everything else is %-encoded.
fn encode_component(text: &str) -> String {
    text.bytes()
        .map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") })
        .collect()
}

/// Opens another window of the program on a page (a right click, "open in another window").
/// Async: creating a window from a synchronous command blocks on Windows.
#[tauri::command]
async fn open_window(app: AppHandle, view: String) -> Result<(), String> {
    if view.is_empty() || view.len() > 400 || !view.starts_with('{') {
        return Err("invalid view".into());
    }
    let label = format!("view-{}", NEXT_WINDOW.fetch_add(1, Ordering::Relaxed));
    let url = format!("index.html#view={}", encode_component(&view));
    WebviewWindowBuilder::new(&app, label, WebviewUrl::App(url.into()))
        .title(WINDOW_TITLE)
        .inner_size(1100.0, 720.0)
        .min_inner_size(720.0, 520.0)
        .build()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

/// An extra window closes itself when the session ends.
#[tauri::command]
fn close_window(window: WebviewWindow) -> Result<(), String> {
    if window.label() == "main" {
        return Ok(());
    }
    window.close().map_err(|e| e.to_string())
}

/// Returns a valid access token, refreshing it when needed. None = the session is over.
async fn access_token(shared: &Shared, force_refresh: bool) -> Result<(Server, String), String> {
    let mut session = shared.lock().await;
    let server = session.server.clone().ok_or("UNAUTHENTICATED")?;
    let tokens = session.tokens.as_ref().ok_or("UNAUTHENTICATED")?;
    if !force_refresh && Instant::now() < tokens.access_valid_until {
        return Ok((server, tokens.access.clone()));
    }
    let body = json!({ "refreshToken": tokens.refresh });
    let reply = server.send("POST", "/api/auth/refresh", Some(&body), &headers(None, false)).await.map_err(|_| "NETWORK")?;
    // The server is there but cannot answer now (a restore, a restart...): the session is not over.
    if reply.status >= 500 || reply.status == 429 {
        return Err("NETWORK".into());
    }
    if reply.status != 200 {
        session.tokens = None;
        let code = reply.body.get("code").and_then(|c| c.as_str()).unwrap_or("UNAUTHENTICATED").to_string();
        return Err(code);
    }
    let tokens = tokens_from(&reply.body).ok_or("UNAUTHENTICATED")?;
    let access = tokens.access.clone();
    session.tokens = Some(tokens);
    Ok((server, access))
}

#[tauri::command]
async fn api_request(
    app: AppHandle,
    state: State<'_, Shared>,
    method: String,
    path: String,
    body: Option<Value>,
    user_active: bool,
    as_of: Option<String>,
    late_reason: Option<String>,
) -> Result<Value, Value> {
    let shared = state.inner().clone();
    // The result of a long operation (owner decision 01/01/2027): asked without the session, which a restore may
    // have replaced. Only this computer knows the id.
    if method == "GET" && path.starts_with("/api/tasks/") {
        let reply = server_for(&app)?.send("GET", &path, None, &headers(None, false)).await.map_err(link_error)?;
        return if reply.status < 400 { Ok(reply.body) } else { Err(reply.body) };
    }
    // Historical entry (Phase 7): the operation date chosen by the manager, and the reason of a late policy.
    let mut extra: Vec<(String, String)> = Vec::new();
    if let Some(day) = as_of {
        let ok = day.len() == 10 && day.chars().enumerate().all(|(i, c)| if i == 4 || i == 7 { c == '-' } else { c.is_ascii_digit() });
        if !ok {
            return Err(json!({ "code": "HISTORICAL_DATE_INVALID" }));
        }
        extra.push(("x-alyassir-as-of".into(), day));
    }
    if let Some(reason) = late_reason {
        let ok = reason.len() <= 3000 && reason.chars().all(|c| c.is_ascii_alphanumeric() || "%-_.~!*'()".contains(c));
        if !ok {
            return Err(json!({ "code": "LATE_REASON_REQUIRED" }));
        }
        extra.push(("x-alyassir-late-reason".into(), reason));
    }
    let mut refreshed = false;
    let mut searched = false;
    loop {
        let (server, access) = match access_token(&shared, false).await {
            Ok(v) => v,
            Err(code) if code == "NETWORK" => {
                if !searched && relocate_session(&app, &shared).await {
                    searched = true;
                    continue;
                }
                return Err(json!({ "code": "NETWORK" }));
            }
            Err(code) => {
                end_session(&app, &shared, &code).await;
                return Err(json!({ "code": code }));
            }
        };
        let mut all = headers(Some(&access), user_active);
        all.extend(extra.iter().cloned());
        let reply = match server.send(&method, &path, body.as_ref(), &all).await {
            Ok(reply) => reply,
            Err(e) => {
                // Sent again only when that is harmless: it never left this computer, or it only reads.
                let harmless = matches!(e, LinkError::Unreachable { sent, .. } if !sent || method == "GET");
                if harmless && !searched && relocate(&app, &shared, &server).await {
                    searched = true;
                    continue;
                }
                return Err(link_error(e));
            }
        };
        if reply.status == 401 {
            let code = reply.body.get("code").and_then(|c| c.as_str()).unwrap_or("UNAUTHENTICATED").to_string();
            // An expired access token: refresh once and retry. Any other 401 ends the session.
            if code == "UNAUTHENTICATED" && !refreshed {
                refreshed = true;
                match access_token(&shared, true).await {
                    Ok(_) => continue,
                    Err(code) if code == "NETWORK" => return Err(json!({ "code": code })),
                    Err(code) => {
                        end_session(&app, &shared, &code).await;
                        return Err(json!({ "code": code }));
                    }
                }
            }
            end_session(&app, &shared, &code).await;
            return Err(reply.body);
        }
        if reply.status == 403 && reply.body.get("code").and_then(|c| c.as_str()) == Some("ACCOUNT_DISABLED") {
            end_session(&app, &shared, "ACCOUNT_DISABLED").await;
        }
        if reply.status >= 400 {
            return Err(reply.body);
        }
        return Ok(reply.body);
    }
}

/// Keeps the realtime link up for the whole session, reconnecting after any loss (SPEC 3.2).
fn spawn_socket(app: AppHandle, shared: Shared) -> tauri::async_runtime::JoinHandle<()> {
    tauri::async_runtime::spawn(async move {
        let mut force_refresh = false;
        loop {
            let (server, token) = match access_token(&shared, force_refresh).await {
                Ok(v) => v,
                Err(code) if code == "NETWORK" => {
                    let _ = app.emit(EVENT_LINK, json!({ "state": "disconnected" }));
                    relocate_session(&app, &shared).await;
                    tokio::time::sleep(Duration::from_secs(3)).await;
                    continue;
                }
                Err(code) => {
                    // The session is over (idle time, disabled account...): tell the UI and stop.
                    {
                        let mut session = shared.lock().await;
                        session.tokens = None;
                        session.socket = None;
                    }
                    let _ = app.emit(EVENT_SESSION_ENDED, json!({ "code": code }));
                    return;
                }
            };
            let emitter = app.clone();
            let connected = Arc::new(AtomicBool::new(false));
            let (seen, known_server, known_token) = (connected.clone(), server.clone(), token.clone());
            let end = server_link::socket::run(&server, &token, move |event| match event {
                // After a (re)connection the UI refetches everything it shows.
                SocketEvent::Connected => {
                    seen.store(true, Ordering::Relaxed);
                    tauri::async_runtime::spawn(learn_addresses(emitter.clone(), known_server.clone(), known_token.clone()));
                    let _ = emitter.emit(EVENT_LINK, json!({ "state": "connected" }));
                }
                SocketEvent::Changed(topic) => {
                    let _ = emitter.emit(EVENT_CHANGED, json!({ "topic": topic }));
                }
            })
            .await;
            let _ = app.emit(EVENT_LINK, json!({ "state": "disconnected" }));
            force_refresh = end == SocketEnd::Unauthorized;
            if !force_refresh && !connected.load(Ordering::Relaxed) {
                relocate(&app, &shared, &server).await;
            }
            tokio::time::sleep(Duration::from_secs(if force_refresh { 1 } else { 3 })).await;
        }
    })
}

fn main() {
    tauri::Builder::default()
        .manage(Shared::default())
        .manage(Finder::default())
        .invoke_handler(tauri::generate_handler![
            probe_server,
            check_server,
            load_server,
            save_server,
            api_login,
            api_recover,
            api_logout,
            api_request,
            open_whatsapp,
            save_download,
            has_session,
            open_window,
            close_window
        ])
        // Closing the first window closes the whole program, its other windows too.
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { .. } = event {
                if window.label() == "main" {
                    window.app_handle().exit(0);
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running Alyassir");
}
