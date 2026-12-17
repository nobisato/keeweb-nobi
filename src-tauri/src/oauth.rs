//! Sign-in with PKCE. The browser returns to a one-off listener on the loopback address.
use crate::config::Provider;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use futures_util::future::{select, Either};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::Path;
use std::pin::pin;
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use url::Url;

const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(300);
const KEYRING_SERVICE: &str = "keeweb-nobi";

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Client {
    pub id: String,
    /// Google issues one for desktop apps too, and does not treat it as confidential.
    pub secret: String,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Clients {
    pub google: Client,
    pub microsoft: Client,
}

impl Clients {
    /// IDs built into the app, unless `oauth.json` in the config folder names others.
    pub fn load(path: &Path) -> Clients {
        if let Some(c) = std::fs::read(path).ok().and_then(|t| serde_json::from_slice(&t).ok()) {
            return c;
        }
        let env = |v: Option<&str>| v.unwrap_or_default().to_string();
        Clients {
            google: Client {
                id: env(option_env!("NOBI_GOOGLE_CLIENT_ID")),
                secret: env(option_env!("NOBI_GOOGLE_CLIENT_SECRET")),
            },
            microsoft: Client { id: env(option_env!("NOBI_MICROSOFT_CLIENT_ID")), secret: String::new() },
        }
    }

    pub fn get(&self, p: Provider) -> &Client {
        match p {
            Provider::OneDrive => &self.microsoft,
            Provider::GDrive => &self.google,
        }
    }
}

pub struct Endpoints {
    pub auth: String,
    pub token: String,
}

impl Endpoints {
    pub fn of(p: Provider) -> Endpoints {
        let (auth, token) = match p {
            Provider::OneDrive => (
                "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
                "https://login.microsoftonline.com/common/oauth2/v2.0/token",
            ),
            Provider::GDrive => {
                ("https://accounts.google.com/o/oauth2/v2/auth", "https://oauth2.googleapis.com/token")
            }
        };
        Endpoints { auth: auth.into(), token: token.into() }
    }
}

#[derive(Deserialize)]
struct TokenReply {
    access_token: String,
    refresh_token: Option<String>,
    #[serde(default = "hour")]
    expires_in: u64,
}

fn hour() -> u64 {
    3600
}

#[derive(Clone)]
pub struct Access {
    pub token: String,
    pub until: Instant,
}

pub struct SignIn {
    pub access: Access,
    pub refresh: String,
    /// Files chosen in Google Picker.
    pub picked: Vec<String>,
}

fn random_token() -> String {
    let mut b = [0u8; 32];
    getrandom::fill(&mut b).expect("system random source");
    URL_SAFE_NO_PAD.encode(b)
}

pub fn challenge(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier))
}

pub fn auth_url(p: Provider, ep: &Endpoints, client: &Client, redirect: &str, state: &str, challenge: &str) -> Url {
    let mut u = Url::parse(&ep.auth).expect("valid endpoint");
    u.query_pairs_mut()
        .append_pair("client_id", &client.id)
        .append_pair("redirect_uri", redirect)
        .append_pair("response_type", "code")
        .append_pair("state", state)
        .append_pair("code_challenge", challenge)
        .append_pair("code_challenge_method", "S256");
    match p {
        Provider::OneDrive => u
            .query_pairs_mut()
            .append_pair("scope", "Files.ReadWrite offline_access")
            .append_pair("prompt", "select_account"),
        Provider::GDrive => u
            .query_pairs_mut()
            .append_pair("scope", "https://www.googleapis.com/auth/drive.file")
            .append_pair("access_type", "offline")
            .append_pair("prompt", "consent")
            .append_pair("trigger_onepick", "true")
            .append_pair("allow_multiple", "true"),
    };
    u
}

/// Listens on a free port of this computer only. With `both`, also on IPv6: browsers may try that first for
/// "localhost", and another program could otherwise take the same port there.
async fn listen(both: bool) -> std::io::Result<(TcpListener, Option<TcpListener>)> {
    let mut tries = 0;
    loop {
        let v4 = TcpListener::bind(("127.0.0.1", 0)).await?;
        if !both {
            return Ok((v4, None));
        }
        match TcpListener::bind(("::1", v4.local_addr()?.port())).await {
            Ok(v6) => return Ok((v4, Some(v6))),
            Err(e) if e.kind() == std::io::ErrorKind::AddrInUse && tries < 10 => tries += 1,
            Err(e) if e.kind() == std::io::ErrorKind::AddrInUse => return Err(e),
            // No IPv6 here.
            Err(_) => return Ok((v4, None)),
        }
    }
}

async fn accept(v4: &TcpListener, v6: Option<&TcpListener>) -> std::io::Result<TcpStream> {
    let Some(v6) = v6 else { return Ok(v4.accept().await?.0) };
    let (a, b) = (pin!(v4.accept()), pin!(v6.accept()));
    match select(a, b).await {
        Either::Left((r, _)) | Either::Right((r, _)) => Ok(r?.0),
    }
}

/// Waits for the redirect that carries our `state`; anything else gets a 404 and is ignored.
async fn wait_for_code(
    (v4, v6): (TcpListener, Option<TcpListener>),
    state: &str,
) -> Result<HashMap<String, String>, String> {
    loop {
        let mut sock = accept(&v4, v6.as_ref()).await.map_err(|e| e.to_string())?;
        let mut buf = vec![0u8; 16 * 1024];
        let mut len = 0;
        // Only the request line matters.
        let read = async {
            while len < buf.len() && !buf[..len].contains(&b'\n') {
                match sock.read(&mut buf[len..]).await {
                    Ok(0) | Err(_) => break,
                    Ok(n) => len += n,
                }
            }
        };
        let _ = tokio::time::timeout(Duration::from_secs(5), read).await;
        let text = String::from_utf8_lossy(&buf[..len]);
        let target = text.strip_prefix("GET ").and_then(|t| t.split(' ').next()).unwrap_or("");
        let query: HashMap<String, String> = Url::parse("http://127.0.0.1")
            .and_then(|b| b.join(target))
            .map(|u| u.query_pairs().into_owned().collect())
            .unwrap_or_default();
        let ours = query.get("state").is_some_and(|s| s == state);
        let (status, body) = if ours {
            ("200 OK", "You can close this tab and return to KeeWeb Nobi.")
        } else {
            ("404 Not Found", "Not found")
        };
        let reply = format!(
            "HTTP/1.1 {status}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        let _ = sock.write_all(reply.as_bytes()).await;
        let _ = sock.shutdown().await;
        if ours {
            return Ok(query);
        }
    }
}

pub async fn sign_in(
    http: &reqwest::Client,
    p: Provider,
    ep: &Endpoints,
    client: &Client,
    open: impl FnOnce(&str) -> Result<(), String>,
) -> Result<SignIn, String> {
    if client.id.is_empty() {
        return Err("not-configured".into());
    }
    let listener = listen(p == Provider::OneDrive).await.map_err(|e| e.to_string())?;
    let port = listener.0.local_addr().map_err(|e| e.to_string())?.port();
    // Microsoft accepts any port only for the name "localhost".
    let host = if p == Provider::OneDrive { "localhost" } else { "127.0.0.1" };
    let redirect = format!("http://{host}:{port}");
    let (state, verifier) = (random_token(), random_token());
    open(auth_url(p, ep, client, &redirect, &state, &challenge(&verifier)).as_str())?;

    let query = tokio::time::timeout(SIGN_IN_TIMEOUT, wait_for_code(listener, &state))
        .await
        .map_err(|_| "sign-in-timeout")??;
    let code = query.get("code").ok_or("sign-in-cancelled")?;
    let reply = token_request(
        http,
        ep,
        client,
        &[
            ("grant_type", "authorization_code"),
            ("code", code),
            ("redirect_uri", &redirect),
            ("code_verifier", &verifier),
        ],
    )
    .await?;
    let refresh = reply.refresh_token.clone().ok_or("sign-in-failed")?;
    let picked = query
        .get("picked_file_ids")
        .map(|s| s.split(',').filter(|s| !s.is_empty()).map(String::from).collect())
        .unwrap_or_default();
    Ok(SignIn { access: access(reply), refresh, picked })
}

fn access(r: TokenReply) -> Access {
    Access { token: r.access_token, until: Instant::now() + Duration::from_secs(r.expires_in.saturating_sub(60)) }
}

/// Returns a new access token, and a new refresh token if the server rotated it.
pub async fn refresh(
    http: &reqwest::Client,
    ep: &Endpoints,
    client: &Client,
    token: &str,
) -> Result<(Access, Option<String>), String> {
    let mut r =
        token_request(http, ep, client, &[("grant_type", "refresh_token"), ("refresh_token", token)]).await?;
    let rotated = r.refresh_token.take();
    Ok((access(r), rotated))
}

async fn token_request(
    http: &reqwest::Client,
    ep: &Endpoints,
    client: &Client,
    params: &[(&str, &str)],
) -> Result<TokenReply, String> {
    let mut form = params.to_vec();
    form.push(("client_id", &client.id));
    if !client.secret.is_empty() {
        form.push(("client_secret", &client.secret));
    }
    let res = http.post(&ep.token).form(&form).send().await.map_err(|_| "offline")?;
    match res.status().as_u16() {
        200 => res.json().await.map_err(|_| "sign-in-failed".into()),
        400 | 401 => Err("auth".into()),
        _ => Err("offline".into()),
    }
}

fn entry(p: Provider) -> Result<keyring::Entry, String> {
    let name = if p == Provider::OneDrive { "onedrive" } else { "gdrive" };
    keyring::Entry::new(KEYRING_SERVICE, name).map_err(|_| "keyring".into())
}

pub fn load_refresh(p: Provider) -> Result<Option<String>, String> {
    match entry(p)?.get_password() {
        Ok(t) => Ok(Some(t)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(_) => Err("keyring".into()),
    }
}

pub fn store_refresh(p: Provider, token: &str) -> Result<(), String> {
    entry(p)?.set_password(token).map_err(|_| "keyring".into())
}

pub fn forget_refresh(p: Provider) -> Result<(), String> {
    match entry(p)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(_) => Err("keyring".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use wiremock::matchers::{body_string_contains, method};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    /// Read-only check against the real keyring: cargo test -- --ignored
    #[tokio::test]
    #[ignore]
    async fn system_keyring_answers() {
        let r = tokio::task::spawn_blocking(|| load_refresh(Provider::OneDrive)).await.unwrap();
        assert!(r.is_ok(), "{r:?}");
    }

    #[test]
    fn pkce_example_from_rfc7636() {
        assert_eq!(
            challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
    }

    #[tokio::test]
    async fn localhost_is_answered_on_both_addresses() {
        for host in ["127.0.0.1", "[::1]"] {
            let l = listen(true).await.unwrap();
            if l.1.is_none() {
                return; // No IPv6 on this computer.
            }
            let url = format!("http://{host}:{}/?state=s&code=c", l.0.local_addr().unwrap().port());
            tokio::spawn(reqwest::get(url));
            assert_eq!(wait_for_code(l, "s").await.unwrap()["code"], "c");
        }
    }

    #[tokio::test]
    async fn full_sign_in_ignores_forged_redirects() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(body_string_contains("code=good"))
            .and(body_string_contains("code_verifier="))
            .respond_with(ResponseTemplate::new(200).set_body_json(
                serde_json::json!({"access_token": "A", "refresh_token": "R", "expires_in": 3600}),
            ))
            .mount(&server)
            .await;
        let ep = Endpoints { auth: "https://example.com/auth".into(), token: server.uri() };
        let client = Client { id: "cid".into(), secret: String::new() };
        let http = reqwest::Client::new();
        let browser = |u: &str| {
            let u = Url::parse(u).unwrap();
            let q: HashMap<_, _> = u.query_pairs().into_owned().collect();
            assert_eq!(q["scope"], "https://www.googleapis.com/auth/drive.file");
            let (redirect, state) = (q["redirect_uri"].clone(), q["state"].clone());
            tokio::spawn(async move {
                let bad = reqwest::get(format!("{redirect}/?code=evil&state=wrong")).await.unwrap();
                assert_eq!(bad.status(), 404);
                reqwest::get(format!("{redirect}/?code=good&state={state}&picked_file_ids=f1,f2")).await.unwrap();
            });
            Ok(())
        };
        let s = sign_in(&http, Provider::GDrive, &ep, &client, browser).await.unwrap();
        assert_eq!((s.access.token.as_str(), s.refresh.as_str()), ("A", "R"));
        assert_eq!(s.picked, ["f1", "f2"]);
    }
}
