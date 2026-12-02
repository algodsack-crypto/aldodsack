//! Device-local Sign in with ChatGPT. Only the explicitly projected DTOs cross IPC.
use std::{
    collections::HashMap,
    fs::{self, File},
    io::{ErrorKind, Read, Write},
    net::TcpListener,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use crate::app_session::{AI_PERMISSION_ENDPOINT, AppGate, Lease, SessionProof, USER_ENDPOINT};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use jsonwebtoken::{
    Algorithm, DecodingKey, Validation, decode, decode_header,
    jwk::{JwkSet, KeyAlgorithm, KeyOperations, PublicKeyUse},
};
use reqwest::blocking::{Client, Response};
use ring::{
    aead, digest,
    rand::{SecureRandom, SystemRandom},
};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use tauri::{Manager, Url};
#[cfg(test)]
use tiny_http::Server;
use uuid::Uuid;
use zeroize::Zeroizing;

const ISSUER: &str = "https://auth.openai.com";
const RESOURCE: &str = "https://api.openai.com/v1";
const DIRECT: &str = "chatgpt.tokens.use.direct";
const SCOPE: &str = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
const BOOTSTRAP: &str = "dynamic_agent_client";
const SERVICE: &str = "com.algodsack.aldodsack.chatgpt.v1";

type Result<T> = std::result::Result<T, AuthError>;

// Do not attach URLs, provider bodies, JWT or credential-manager diagnostics to IPC errors.
#[derive(Debug, Serialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum AuthError {
    NetworkOffline,
    ProfileChanged,
    UnsafeContent,
    InvalidRequest,
    Cancelled,
    ModelUnavailable,
    Unauthenticated,
    PermissionDenied,
    Busy,
    Browser,
    Callback,
    Timeout,
    Denied,
    Identity,
    AccessTokenExpired,
    InvalidGrant,
    InvalidClient,
    PlanUsageDenied,
    LimitReached,
    ReconnectRequired,
    Disconnected,
    Temporary,
    Vault,
}

fn random<const N: usize>() -> Result<[u8; N]> {
    let mut bytes = [0; N];
    SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| AuthError::Temporary)?;
    Ok(bytes)
}

pub(crate) fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn challenge(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(digest::digest(&digest::SHA256, verifier.as_bytes()))
}

struct Attempt {
    redirect: String,
    verifier: String,
    state: String,
    nonce: String,
    consumed: bool,
}

impl Attempt {
    fn new(port: u16) -> Result<Self> {
        Ok(Self {
            redirect: format!("http://127.0.0.1:{port}/auth/callback"),
            verifier: URL_SAFE_NO_PAD.encode(random::<32>()?),
            state: URL_SAFE_NO_PAD.encode(random::<32>()?),
            nonce: URL_SAFE_NO_PAD.encode(random::<32>()?),
            consumed: false,
        })
    }

    fn authorize(&self, host: &str, profile: Option<&Profile>, consent: bool) -> Url {
        let mut url = Url::parse("https://auth.openai.com/api/accounts/authorize").unwrap();
        {
            let mut q = url.query_pairs_mut();
            q.extend_pairs([
                ("client_id", profile.map_or(BOOTSTRAP, |p| &p.client)),
                ("ext_agent_host_id", host),
                ("response_type", "code"),
                ("redirect_uri", &self.redirect),
                ("resource", RESOURCE),
                ("scope", SCOPE),
                ("state", &self.state),
                ("nonce", &self.nonce),
                ("code_challenge_method", "S256"),
                ("code_challenge", &challenge(&self.verifier)),
            ]);
            if let Some(p) = profile {
                if let Some(email) = &p.email {
                    q.append_pair("login_hint", email);
                }
                if consent {
                    q.append_pair("prompt", "consent");
                }
            } else {
                q.append_pair("agent_name_hint", "Gerenciador E-commerce");
            }
        }
        url
    }

    fn callback(&mut self, target: &str, selected: Option<&str>) -> Result<(String, String)> {
        if self.consumed
            || !target.starts_with("/auth/callback?")
            || target.contains('#')
            || target.len() > 16384
        {
            return Err(AuthError::Callback);
        }
        let url =
            Url::parse(&format!("http://127.0.0.1{target}")).map_err(|_| AuthError::Callback)?;
        let mut q = HashMap::new();
        for (k, v) in url.query_pairs() {
            if q.insert(k, v).is_some() {
                return Err(AuthError::Callback);
            }
        }
        if q.get("state").map(|v| v.as_ref()) != Some(self.state.as_str()) {
            return Err(AuthError::Callback);
        }
        if q.contains_key("error") {
            self.consumed = true;
            return Err(AuthError::Denied);
        }
        let code = q
            .get("code")
            .filter(|s| !s.is_empty())
            .ok_or(AuthError::Callback)?;
        let returned = q.get("client_id").map(|s| s.as_ref());
        let client = returned
            .or(selected)
            .filter(|s| !s.is_empty() && *s != BOOTSTRAP)
            .ok_or(AuthError::Callback)?;
        if selected.is_some_and(|s| s != client) {
            return Err(AuthError::Callback);
        }
        self.consumed = true;
        Ok((code.to_string(), client.to_owned()))
    }
}

const CALLBACK_LIFETIME: Duration = Duration::from_secs(180);
const CLIENT_LIFETIME: Duration = Duration::from_secs(1);
const MAX_HEADERS: usize = 16 * 1024;

fn listener() -> Result<(TcpListener, Attempt)> {
    let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(|_| AuthError::Callback)?;
    listener
        .set_nonblocking(true)
        .map_err(|_| AuthError::Callback)?;
    let port = listener
        .local_addr()
        .map_err(|_| AuthError::Callback)?
        .port();
    Ok((listener, Attempt::new(port)?))
}

fn poll_io<T>(
    deadline: Instant,
    check: &impl Fn() -> Result<()>,
    mut op: impl FnMut() -> std::io::Result<T>,
) -> Result<T> {
    loop {
        check()?;
        let left = deadline
            .checked_duration_since(Instant::now())
            .ok_or(AuthError::Timeout)?;
        match op() {
            Ok(value) => return Ok(value),
            Err(e) if e.kind() == ErrorKind::WouldBlock => {
                std::thread::sleep(left.min(Duration::from_millis(15)))
            }
            Err(e) if e.kind() == ErrorKind::Interrupted => continue,
            Err(_) => return Err(AuthError::Callback),
        }
    }
}

fn callback_request(
    socket: &mut impl Read,
    host: &str,
    until: Instant,
    check: &impl Fn() -> Result<()>,
    attempt: &mut Attempt,
    selected: Option<&str>,
) -> Result<(String, String)> {
    let mut bytes = [0u8; MAX_HEADERS];
    let mut used = 0;
    while used < bytes.len() {
        let n = poll_io(until, check, || socket.read(&mut bytes[used..]))?;
        if n == 0 {
            return Err(AuthError::Callback);
        }
        let start = used.saturating_sub(3);
        used += n;
        if !bytes[start..used].windows(4).any(|w| w == b"\r\n\r\n") {
            continue;
        }
        let mut headers = [httparse::EMPTY_HEADER; 32];
        let mut req = httparse::Request::new(&mut headers);
        if req.parse(&bytes[..used]) != Ok(httparse::Status::Complete(used))
            || req.method != Some("GET")
        {
            return Err(AuthError::Callback);
        }
        let mut hosts = req
            .headers
            .iter()
            .filter(|h| h.name.eq_ignore_ascii_case("Host"));
        if hosts.next().map(|h| h.value) != Some(host.as_bytes()) || hosts.next().is_some() {
            return Err(AuthError::Callback);
        }
        for h in req.headers.iter() {
            if h.name.eq_ignore_ascii_case("transfer-encoding")
                || h.name.eq_ignore_ascii_case("expect")
                || (h.name.eq_ignore_ascii_case("content-length") && h.value != b"0")
            {
                return Err(AuthError::Callback);
            }
        }
        return attempt.callback(req.path.ok_or(AuthError::Callback)?, selected);
    }
    Err(AuthError::Callback)
}

fn wait_callback(
    server: &TcpListener,
    attempt: &mut Attempt,
    client: Option<&str>,
    check: impl Fn() -> Result<()>,
) -> Result<(String, String)> {
    let deadline = Instant::now() + CALLBACK_LIFETIME;
    let host = server
        .local_addr()
        .map_err(|_| AuthError::Callback)?
        .to_string();
    for _ in 0..64 {
        let (mut socket, _) = poll_io(deadline, &check, || server.accept())?;
        socket
            .set_nonblocking(true)
            .map_err(|_| AuthError::Callback)?;
        let until = deadline.min(Instant::now() + CLIENT_LIFETIME);
        let result = callback_request(&mut socket, &host, until, &check, attempt, client);
        check()?;
        let (status, message) = if result.is_ok() {
            ("200 OK", "Retorne ao Gerenciador E-commerce.")
        } else {
            ("400 Bad Request", "Retorno recusado.")
        };
        let response = format!(
            "HTTP/1.1 {status}\r\nConnection: close\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\n\r\n{message}",
            message.len()
        );
        let mut remaining = response.as_bytes();
        while !remaining.is_empty() {
            match poll_io(until, &check, || socket.write(remaining)) {
                Ok(0) | Err(_) => break,
                Ok(n) => remaining = &remaining[n..],
            }
        }
        if attempt.consumed {
            return result;
        }
    }
    Err(AuthError::Callback)
}

#[derive(Default, Deserialize)]
struct Identity {
    sub: String,
    email: Option<String>,
    nonce: Option<String>,
    azp: Option<String>,
    aud: serde_json::Value,
    iat: u64,
    exp: u64,
    #[serde(rename = "https://api.openai.com/auth")]
    workspace: Option<WorkspaceClaim>,
}
#[derive(Deserialize)]
struct WorkspaceClaim {
    chatgpt_account_id: Option<String>,
}

#[derive(Clone, Copy)]
enum IdentityCheck<'a> {
    SignIn(&'a str),
    PendingRotation,
}

#[derive(PartialEq, Eq)]
enum PendingIdentity {
    Ready,
    Renew,
}

fn verify_identity(
    jwt: &str,
    keys: &JwkSet,
    client: &str,
    check: IdentityCheck<'_>,
) -> Result<Identity> {
    let invalid = AuthError::Identity;
    let h = decode_header(jwt).map_err(|_| invalid)?;
    let jwk = keys.find(h.kid.as_deref().ok_or(invalid)?).ok_or(invalid)?;
    if h.alg != Algorithm::RS256
        || jwk
            .common
            .key_algorithm
            .is_some_and(|a| a != KeyAlgorithm::RS256)
        || jwk
            .common
            .public_key_use
            .as_ref()
            .is_some_and(|u| u != &PublicKeyUse::Signature)
        || jwk
            .common
            .key_operations
            .as_ref()
            .is_some_and(|ops| !ops.contains(&KeyOperations::Verify))
    {
        return Err(invalid);
    }
    let mut rules = Validation::new(Algorithm::RS256);
    rules.set_issuer(&[ISSUER]);
    rules.set_audience(&[client]);
    rules.set_required_spec_claims(&["exp", "iss", "aud", "sub"]);
    rules.leeway = 0;
    rules.validate_nbf = true;
    // A historical, fully authenticated identity can authorize renewal only.
    // The pending grant stays quarantined until a current grant replaces it.
    rules.validate_exp = matches!(check, IdentityCheck::SignIn(_));
    let key = DecodingKey::from_jwk(jwk).map_err(|_| invalid)?;
    let id = decode::<Identity>(jwt, &key, &rules)
        .map_err(|_| invalid)?
        .claims;
    if id.sub.is_empty()
        || id.iat > now() + 60
        || id.iat >= id.exp
        || matches!(check, IdentityCheck::SignIn(n) if id.nonce.as_deref()!=Some(n))
        || id.azp.as_deref().is_some_and(|party| party != client)
        || (id.aud.as_array().is_some_and(|v| v.len() > 1) && id.azp.is_none())
    {
        return Err(invalid);
    }
    Ok(id)
}

#[derive(Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Status {
    Disconnected,
    Connecting,
    Connected,
    PlanUsageDenied,
    ReconnectRequired,
    LimitReached,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatGptSessionSummary {
    status: Status,
    email: Option<String>,
    workspace: Option<String>,
    active_profile_id: Option<String>,
    profiles: Vec<AccountChoice>,
    plan_usage_enabled: bool,
    remote_revocation_confirmed: Option<bool>,
}
#[derive(Clone, Serialize)]
struct AccountChoice {
    id: String,
    email: Option<String>,
    workspace: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct Device {
    host: String,
    profiles: Vec<Profile>,
    active: Option<String>,
    pending: Option<String>,
}
#[derive(Serialize, Deserialize)]
struct Profile {
    id: String,
    client: String,
    subject: Option<String>,
    email: Option<String>,
    workspace: Option<String>,
    nonce: Option<String>,
    scope: String,
    expires: u64,
    status: Status,
    #[serde(default)]
    pending_identity_check: bool,
    #[serde(default)]
    inference_limited: bool,
    #[serde(skip)]
    tokens: Tokens,
}
// Deliberately neither Serialize nor Debug. Only the vault codec can persist these bytes.
#[derive(Default)]
struct Tokens {
    access: String,
    refresh: String,
    id: String,
}
#[derive(Deserialize)]
struct TokenReply {
    access_token: Option<String>,
    refresh_token: Option<String>,
    id_token: Option<String>,
    scope: Option<String>,
    token_type: Option<String>,
    expires_in: Option<u64>,
}

impl Profile {
    fn plan(&self) -> bool {
        self.scope.split_ascii_whitespace().any(|s| s == DIRECT)
    }
    fn needs_refresh(&self, time: u64) -> bool {
        self.expires <= time.saturating_add(60) && !self.tokens.access.is_empty()
    }
    fn apply_refresh(&mut self, reply: TokenReply, time: u64) -> Result<()> {
        let access = reply
            .access_token
            .filter(|s| !s.is_empty())
            .ok_or(AuthError::Identity)?;
        let ttl = reply
            .expires_in
            .filter(|t| *t > 0)
            .ok_or(AuthError::Identity)?;
        if !reply
            .token_type
            .is_some_and(|s| s.eq_ignore_ascii_case("bearer"))
        {
            return Err(AuthError::Identity);
        }
        self.tokens.access = access;
        if let Some(token) = reply.refresh_token {
            self.tokens.refresh = token;
        }
        if let Some(token) = reply.id_token {
            self.tokens.id = token;
        }
        if let Some(scope) = reply.scope {
            self.scope = scope;
        }
        self.expires = time.saturating_add(ttl);
        self.status = if self.plan() {
            Status::Connected
        } else {
            Status::PlanUsageDenied
        };
        Ok(())
    }
    fn mark_revoked(&mut self) {
        // Retain the refresh credential solely for explicit remote disconnect.
        let renewable = std::mem::take(&mut self.tokens.refresh);
        self.clear(Status::ReconnectRequired);
        self.tokens.refresh = renewable;
    }
    fn clear(&mut self, status: Status) {
        self.pending_identity_check = false;
        self.tokens = Tokens::default();
        self.scope.clear();
        self.expires = 0;
        self.nonce = None;
        self.status = status;
    }
}

impl Device {
    fn new() -> Self {
        Self {
            host: Uuid::new_v4().urn().to_string(),
            profiles: vec![],
            active: None,
            pending: None,
        }
    }
    fn register(&mut self, client: &str) -> String {
        if let Some(p) = self.profiles.iter().find(|p| p.client == client) {
            return p.id.clone();
        }
        let id = Uuid::new_v4().to_string();
        self.profiles.push(Profile {
            id: id.clone(),
            client: client.into(),
            subject: None,
            email: None,
            workspace: None,
            nonce: None,
            scope: String::new(),
            expires: 0,
            status: Status::Disconnected,
            pending_identity_check: false,
            inference_limited: false,
            tokens: Tokens::default(),
        });
        self.pending = Some(id.clone());
        id
    }
    fn connect(
        &mut self,
        id: &str,
        identity: Identity,
        reply: TokenReply,
        time: u64,
    ) -> Result<()> {
        let p = self
            .profiles
            .iter_mut()
            .find(|p| p.id == id)
            .ok_or(AuthError::Identity)?;
        if p.subject.as_ref().is_some_and(|s| s != &identity.sub) {
            return Err(AuthError::Identity);
        }
        let mut grant = Profile {
            id: p.id.clone(),
            client: p.client.clone(),
            subject: Some(identity.sub),
            email: identity.email,
            workspace: identity.workspace.and_then(|w| w.chatgpt_account_id),
            nonce: identity.nonce,
            scope: reply.scope.clone().unwrap_or_default(),
            expires: 0,
            status: Status::PlanUsageDenied,
            pending_identity_check: false,
            inference_limited: p.inference_limited,
            tokens: Tokens::default(),
        };
        if reply.access_token.is_some() || grant.plan() {
            grant.apply_refresh(reply, time)?;
        } else {
            grant.tokens.id = reply.id_token.unwrap_or_default();
            grant.tokens.refresh = reply.refresh_token.unwrap_or_default();
        }
        *p = grant;
        self.active = Some(id.into());
        self.pending = None;
        Ok(())
    }
    fn sign_in_profile(
        &self,
        profile_id: Option<&str>,
        new_account: bool,
    ) -> Result<Option<&Profile>> {
        if new_account {
            return Ok(None);
        }
        profile_id
            .or(self.active.as_deref())
            .or(self.pending.as_deref())
            .map(|id| {
                self.profiles
                    .iter()
                    .find(|p| p.id == id)
                    .ok_or(AuthError::Identity)
            })
            .transpose()
    }
    fn require_profile(&self, expected: &str) -> Result<()> {
        match self.active.as_deref() {
            None => Err(AuthError::Disconnected),
            Some(id) if id == expected => Ok(()),
            Some(_) => Err(AuthError::ProfileChanged),
        }
    }

    fn active_profile(&self) -> Option<&Profile> {
        self.profiles
            .iter()
            .find(|p| Some(&p.id) == self.active.as_ref())
    }
    fn active_mut(&mut self) -> Option<&mut Profile> {
        self.profiles
            .iter_mut()
            .find(|p| Some(&p.id) == self.active.as_ref())
    }
    fn summary(&self) -> ChatGptSessionSummary {
        let p = self.active_profile();
        ChatGptSessionSummary {
            status: p.map_or(Status::Disconnected, |p| {
                if p.inference_limited && p.status == Status::Connected {
                    Status::LimitReached
                } else {
                    p.status
                }
            }),
            email: p.and_then(|p| p.email.clone()),
            workspace: p.and_then(|p| p.workspace.clone()),
            active_profile_id: self.active.clone(),
            profiles: self
                .profiles
                .iter()
                .filter(|p| p.subject.is_some())
                .map(|p| AccountChoice {
                    id: p.id.clone(),
                    email: p.email.clone(),
                    workspace: p.workspace.clone(),
                })
                .collect(),
            plan_usage_enabled: p.is_some_and(|p| {
                !p.pending_identity_check && p.plan() && p.status != Status::PlanUsageDenied
            }),
            remote_revocation_confirmed: None,
        }
    }
    fn sign_out(&mut self) {
        if let Some(p) = self.active_mut() {
            p.clear(Status::Disconnected);
        }
    }
}

pub(crate) trait CredentialStore {
    fn read(&self, name: &str) -> Result<Option<Vec<u8>>>;
    fn write(&mut self, name: &str, bytes: &[u8]) -> Result<()>;
}

pub(crate) struct OsVault;

#[cfg(target_os = "windows")]
impl OsVault {
    fn entry(name: &str) -> Result<keyring_core::Entry> {
        use keyring_core::api::CredentialStoreApi;
        use windows_native_keyring_store::Store;
        let options = HashMap::from([("persistence", "local")]);
        Store::new()
            .and_then(|s| s.build(SERVICE, name, Some(&options)))
            .map_err(|_| AuthError::Vault)
    }
}
#[cfg(not(target_os = "windows"))]
impl OsVault {
    fn entry(name: &str) -> Result<keyring::Entry> {
        keyring::Entry::new(SERVICE, name).map_err(|_| AuthError::Vault)
    }
}

impl CredentialStore for OsVault {
    fn read(&self, name: &str) -> Result<Option<Vec<u8>>> {
        match Self::entry(name)?.get_secret() {
            Ok(bytes) => Ok(Some(bytes)),
            #[cfg(target_os = "windows")]
            Err(keyring_core::Error::NoEntry) => Ok(None),
            #[cfg(not(target_os = "windows"))]
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err(AuthError::Vault),
        }
    }
    fn write(&mut self, name: &str, bytes: &[u8]) -> Result<()> {
        Self::entry(name)?
            .set_secret(bytes)
            .map_err(|_| AuthError::Vault)
    }
}

struct UserVault<'a, S> {
    inner: &'a mut S,
    owner: Uuid,
}

impl<S: CredentialStore> CredentialStore for UserVault<'_, S> {
    fn read(&self, name: &str) -> Result<Option<Vec<u8>>> {
        self.inner
            .read(&format!("chatgpt-user-{}-{name}", self.owner))
    }
    fn write(&mut self, name: &str, bytes: &[u8]) -> Result<()> {
        self.inner
            .write(&format!("chatgpt-user-{}-{name}", self.owner), bytes)
    }
}

// WinCred limits an entry to 2560 bytes. Stage encrypted chunks in the inactive
// bank, then commit the new bank, size and one-use key with a single vault write.
// After a crash, only the committed bank is readable. No secret files are used.
const CHUNK: usize = 2400;
const MAX_CHUNKS: usize = 4096;
struct Head {
    bank: u8,
    count: usize,
    key: Zeroizing<[u8; 32]>,
}
impl Head {
    fn read(store: &impl CredentialStore) -> Result<Option<Self>> {
        let Some(data) = store.read("head")? else {
            return Ok(None);
        };
        let data = Zeroizing::new(data);
        if data.len() != 37 || data[0] > 1 {
            return Err(AuthError::Vault);
        }
        let count = u32::from_be_bytes(data[1..5].try_into().unwrap()) as usize;
        if !(1..=MAX_CHUNKS).contains(&count) {
            return Err(AuthError::Vault);
        }
        Ok(Some(Self {
            bank: data[0],
            count,
            key: Zeroizing::new(data[5..].try_into().unwrap()),
        }))
    }
    fn cipher(&self) -> Result<aead::LessSafeKey> {
        Ok(aead::LessSafeKey::new(
            aead::UnboundKey::new(&aead::AES_256_GCM, self.key.as_ref())
                .map_err(|_| AuthError::Vault)?,
        ))
    }
    fn chunk(&self, index: usize) -> String {
        format!("snapshot-{}-{index}", self.bank)
    }
}

fn save(store: &mut impl CredentialStore, device: &Device) -> Result<()> {
    save_checked(store, device, &|| Ok(()))
}

fn save_checked(
    store: &mut impl CredentialStore,
    device: &Device,
    before_commit: &dyn Fn() -> Result<()>,
) -> Result<()> {
    // Metadata is JSON. Token strings are opaque bytes appended only inside this
    // private encryption buffer, and have no serde or Debug implementation.
    let mut buf = Zeroizing::new(serde_json::to_vec(device).map_err(|_| AuthError::Vault)?);
    for p in &device.profiles {
        for value in [&p.tokens.access, &p.tokens.refresh, &p.tokens.id] {
            if value.as_bytes().contains(&0) {
                return Err(AuthError::Identity);
            }
            buf.push(0);
            buf.extend_from_slice(value.as_bytes());
        }
    }
    let count = (buf.len() + aead::AES_256_GCM.tag_len()).div_ceil(CHUNK);
    if count > MAX_CHUNKS {
        return Err(AuthError::Vault);
    }
    let head = Head {
        bank: Head::read(store)?.map_or(0, |h| 1 - h.bank),
        count,
        key: Zeroizing::new(random()?),
    };
    head.cipher()?
        .seal_in_place_append_tag(
            aead::Nonce::assume_unique_for_key([0; 12]),
            aead::Aad::from(SERVICE),
            &mut *buf,
        )
        .map_err(|_| AuthError::Vault)?;
    for (i, chunk) in buf.chunks(CHUNK).enumerate() {
        store.write(&head.chunk(i), chunk)?;
    }
    let mut data = Zeroizing::new(vec![head.bank]);
    data.extend_from_slice(&(count as u32).to_be_bytes());
    data.extend_from_slice(head.key.as_ref());
    before_commit()?;
    store.write("head", &data)
}

fn load(store: &impl CredentialStore) -> Result<Option<Device>> {
    let Some(head) = Head::read(store)? else {
        return Ok(None);
    };
    let mut buf = Zeroizing::new(Vec::with_capacity(head.count * CHUNK));
    for i in 0..head.count {
        let chunk = store.read(&head.chunk(i))?.ok_or(AuthError::Vault)?;
        if chunk.len() > CHUNK {
            return Err(AuthError::Vault);
        }
        buf.extend_from_slice(&chunk);
    }
    let plain = head
        .cipher()?
        .open_in_place(
            aead::Nonce::assume_unique_for_key([0; 12]),
            aead::Aad::from(SERVICE),
            &mut buf,
        )
        .map_err(|_| AuthError::Vault)?;
    let mut parts = plain.split(|c| *c == 0);
    let mut device: Device = serde_json::from_slice(parts.next().ok_or(AuthError::Vault)?)
        .map_err(|_| AuthError::Vault)?;
    for p in &mut device.profiles {
        for value in [
            &mut p.tokens.access,
            &mut p.tokens.refresh,
            &mut p.tokens.id,
        ] {
            *value = std::str::from_utf8(parts.next().ok_or(AuthError::Vault)?)
                .map_err(|_| AuthError::Vault)?
                .to_owned();
        }
    }
    if parts.next().is_some() {
        return Err(AuthError::Vault);
    }
    Ok(Some(device))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatGptModel {
    slug: String,
    display_name: String,
}
#[derive(Deserialize)]
struct Catalog {
    models: Vec<CatalogItem>,
}
#[derive(Deserialize)]
struct CatalogItem {
    slug: String,
    display_name: String,
    visibility: String,
}
fn visible_models(catalog: Catalog) -> Vec<ChatGptModel> {
    catalog
        .models
        .into_iter()
        .filter(|m| m.visibility == "list")
        .map(|m| ChatGptModel {
            slug: m.slug,
            display_name: m.display_name,
        })
        .collect()
}

struct Api {
    lease: Lease,
    authority: String,
    http: Client,
    token: String,
    models: String,
}
pub(crate) fn json<T: DeserializeOwned>(response: Response) -> Result<T> {
    const MAX: u64 = 2 * 1024 * 1024;
    let mut body = Zeroizing::new(Vec::new());
    response
        .take(MAX + 1)
        .read_to_end(&mut body)
        .map_err(|_| AuthError::Temporary)?;
    if body.len() as u64 > MAX {
        return Err(AuthError::Temporary);
    }
    serde_json::from_slice(&body).map_err(|_| AuthError::Temporary)
}

fn provider_error(response: Response) -> AuthError {
    let status = response.status();
    if status.is_server_error() {
        return AuthError::Temporary;
    }
    let body: serde_json::Value = json(response).unwrap_or_default();
    let code = body["error"]["code"]
        .as_str()
        .or(body["error"].as_str())
        .or(body["code"].as_str());
    match code {
        Some(
            "invalid_grant"
            | "invalid_token"
            | "token_revoked"
            | "invalid_refresh_token"
            | "token_expired"
            | "refresh_token_expired"
            | "refresh_token_invalidated"
            | "refresh_token_reused",
        ) => AuthError::InvalidGrant,
        Some("invalid_client") => AuthError::InvalidClient,
        _ => match status.as_u16() {
            403 => AuthError::PlanUsageDenied,
            429 => AuthError::LimitReached,
            _ => AuthError::Temporary,
        },
    }
}
pub(crate) fn transport_error(error: reqwest::Error) -> AuthError {
    if error.is_connect() {
        AuthError::NetworkOffline
    } else {
        AuthError::Temporary
    }
}

fn checked(response: reqwest::Result<Response>) -> Result<Response> {
    let response = response.map_err(transport_error)?;
    if response.status().is_success() {
        Ok(response)
    } else {
        Err(provider_error(response))
    }
}

fn http_client() -> Result<Client> {
    let _ = rustls::crypto::ring::default_provider().install_default();
    Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|_| AuthError::Temporary)
}

impl Api {
    fn authenticated(http: Client, lease: Lease) -> Self {
        Self {
            lease,
            http,
            authority: ISSUER.into(),
            token: format!("{ISSUER}/api/accounts/oauth/token"),
            models: format!("{RESOURCE}/models"),
        }
    }
    fn grant(&self, form: &[(&str, &str)]) -> Result<TokenReply> {
        self.lease.check()?;
        json(checked(self.http.post(&self.token).form(form).send())?)
    }
    fn identity(&self, jwt: &str, client: &str, check: IdentityCheck<'_>) -> Result<Identity> {
        self.lease.check()?;
        let keys = json(checked(
            self.http
                .get(format!("{}/.well-known/jwks.json", self.authority))
                .send(),
        )?)?;
        verify_identity(jwt, &keys, client, check)
    }
    fn sign_in(
        &self,
        store: &mut impl CredentialStore,
        device: &mut Device,
        profile_id: Option<String>,
        new_account: bool,
        consent: bool,
        allow: &dyn Fn() -> Result<()>,
    ) -> Result<ChatGptSessionSummary> {
        let selected = device.sign_in_profile(profile_id.as_deref(), new_account)?;
        let (server, mut attempt) = listener()?;
        let url = attempt.authorize(&device.host, selected, consent);
        allow()?;
        tauri_plugin_opener::open_url(url.as_str(), None::<&str>)
            .map_err(|_| AuthError::Browser)?;
        let (code, client) = wait_callback(
            &server,
            &mut attempt,
            selected.map(|p| p.client.as_str()),
            || self.lease.check(),
        )?;
        drop(server);
        self.complete_sign_in(store, device, &attempt, &client, &code, allow)
    }

    fn complete_sign_in(
        &self,
        store: &mut impl CredentialStore,
        device: &mut Device,
        attempt: &Attempt,
        client: &str,
        code: &str,
        allow: &dyn Fn() -> Result<()>,
    ) -> Result<ChatGptSessionSummary> {
        allow()?;
        let registration = device.register(client);
        // Retain an issued client even if its first code exchange fails.
        save_checked(store, device, allow)?;
        let reply = self.grant(&[
            ("grant_type", "authorization_code"),
            ("client_id", client),
            ("code", code),
            ("code_verifier", &attempt.verifier),
            ("redirect_uri", &attempt.redirect),
            ("resource", RESOURCE),
        ])?;
        let id = self.identity(
            reply.id_token.as_deref().ok_or(AuthError::Identity)?,
            client,
            IdentityCheck::SignIn(&attempt.nonce),
        )?;
        allow()?;
        device.connect(&registration, id, reply, now())?;
        save_checked(store, device, allow)?;
        Ok(device.summary())
    }
    // Only a validated grant may be used. The rotated credentials and this
    // marker share a vault commit, so retrying JWKS never reuses a spent token.
    fn finish_pending_refresh(
        &self,
        store: &mut impl CredentialStore,
        device: &mut Device,
        clock: fn() -> u64,
    ) -> Result<PendingIdentity> {
        let Some(p) = device.active_mut().filter(|p| p.pending_identity_check) else {
            return Ok(PendingIdentity::Ready);
        };
        match self.identity(&p.tokens.id, &p.client, IdentityCheck::PendingRotation) {
            Ok(id)
                if p.subject.as_ref() == Some(&id.sub)
                    && (id.nonce.is_none() || id.nonce == p.nonce) =>
            {
                if id.exp <= clock() {
                    return Ok(PendingIdentity::Renew);
                }
                p.pending_identity_check = false;
                p.status = if p.plan() {
                    Status::Connected
                } else {
                    Status::PlanUsageDenied
                };
                save(store, device)?;
                Ok(PendingIdentity::Ready)
            }
            Ok(_) | Err(AuthError::Identity) => {
                p.clear(Status::ReconnectRequired);
                save(store, device)?;
                Err(AuthError::Identity)
            }
            Err(error) => Err(error),
        }
    }
    fn refresh(
        &self,
        store: &mut impl CredentialStore,
        device: &mut Device,
        force: bool,
    ) -> Result<()> {
        self.refresh_with_clock(store, device, force, now)
    }
    fn refresh_with_clock(
        &self,
        store: &mut impl CredentialStore,
        device: &mut Device,
        force: bool,
        clock: fn() -> u64,
    ) -> Result<()> {
        let renew_expired =
            self.finish_pending_refresh(store, device, clock)? == PendingIdentity::Renew;
        let Some(p) = device.active_mut() else {
            return Ok(());
        };
        if !renew_expired
            && (matches!(p.status, Status::Disconnected | Status::ReconnectRequired)
                || !(force || p.needs_refresh(clock())))
        {
            return Ok(());
        }
        let result = if p.tokens.refresh.is_empty() {
            if !renew_expired && !force && p.expires > clock() {
                return Ok(());
            }
            Err(AuthError::InvalidGrant)
        } else {
            self.grant(&[
                ("grant_type", "refresh_token"),
                ("client_id", &p.client),
                ("refresh_token", &p.tokens.refresh),
                ("resource", RESOURCE),
            ])
        };
        match result {
            Ok(reply) => {
                let needs_validation = reply.id_token.is_some();
                p.apply_refresh(reply, clock())?;
                if renew_expired && !needs_validation {
                    p.tokens.id.clear();
                }
                p.pending_identity_check = needs_validation;
                if needs_validation {
                    p.status = Status::Connecting;
                }
            }
            Err(AuthError::InvalidGrant) => p.clear(Status::ReconnectRequired),
            Err(e) => return Err(e),
        }
        save(store, device)?;
        match self.finish_pending_refresh(store, device, clock)? {
            PendingIdentity::Ready => Ok(()),
            // Bound recovery to one token request per invocation.
            PendingIdentity::Renew => Err(AuthError::Temporary),
        }
    }
    fn inference_token(
        &self,
        store: &mut impl CredentialStore,
        device: &mut Device,
        model: &str,
        retry_after_limit: bool,
    ) -> Result<Zeroizing<String>> {
        if !retry_after_limit
            && device
                .active_profile()
                .is_some_and(|p| p.status == Status::LimitReached)
        {
            return Err(AuthError::LimitReached);
        }
        let catalog = if retry_after_limit {
            self.fetch_catalog(store, device)?
        } else {
            self.list_models(store, device)?
        };
        Self::selected_model_token(device, model, &catalog)
    }
    fn selected_model_token(
        device: &Device,
        model: &str,
        catalog: &[ChatGptModel],
    ) -> Result<Zeroizing<String>> {
        if !catalog.iter().any(|m| m.slug == model) {
            return Err(AuthError::ModelUnavailable);
        }
        let profile = device.active_profile().ok_or(AuthError::Disconnected)?;
        Ok(Zeroizing::new(profile.tokens.access.clone()))
    }
    fn list_models(
        &self,
        store: &mut impl CredentialStore,
        device: &mut Device,
    ) -> Result<Vec<ChatGptModel>> {
        if let Some(p) = device.active_profile().filter(|p| p.inference_limited) {
            return Err(match p.status {
                Status::Disconnected => AuthError::Disconnected,
                Status::ReconnectRequired if !p.pending_identity_check => {
                    AuthError::ReconnectRequired
                }
                Status::PlanUsageDenied => AuthError::PlanUsageDenied,
                _ => AuthError::LimitReached,
            });
        }
        self.fetch_catalog(store, device)
    }

    fn fetch_catalog(
        &self,
        store: &mut impl CredentialStore,
        device: &mut Device,
    ) -> Result<Vec<ChatGptModel>> {
        self.catalog_with_refresh(store, device, false)
    }

    fn catalog_with_refresh(
        &self,
        store: &mut impl CredentialStore,
        device: &mut Device,
        force_refresh: bool,
    ) -> Result<Vec<ChatGptModel>> {
        let mut refreshed = force_refresh;
        self.refresh(store, device, refreshed)?;
        loop {
            let p = device.active_profile().ok_or(AuthError::Disconnected)?;
            match p.status {
                Status::Disconnected => return Err(AuthError::Disconnected),
                Status::ReconnectRequired => return Err(AuthError::ReconnectRequired),
                _ if !p.plan() => return Err(AuthError::PlanUsageDenied),
                _ => {}
            }
            self.lease.check()?;
            let response = self
                .http
                .get(&self.models)
                .bearer_auth(&p.tokens.access)
                .send();
            let catalog = match response {
                Ok(r) if !r.status().is_success() => {
                    let status = r.status().as_u16();
                    let body: serde_json::Value = json(r).unwrap_or_default();
                    Err(crate::chatgpt_inference::resource_error(status, &body))
                }
                other => other.map_err(transport_error),
            };
            match catalog {
                Ok(response) => {
                    let models = visible_models(json(response)?);
                    if p.status != Status::Connected {
                        device.active_mut().unwrap().status = Status::Connected;
                        save(store, device)?;
                    }
                    return Ok(models);
                }
                Err(AuthError::AccessTokenExpired) if !refreshed => {
                    self.refresh(store, device, true)?;
                    refreshed = true;
                }
                Err(AuthError::AccessTokenExpired) => return Err(AuthError::Temporary),
                Err(AuthError::ReconnectRequired) => {
                    device.active_mut().unwrap().mark_revoked();
                    save(store, device)?;
                    return Err(AuthError::ReconnectRequired);
                }
                Err(error) => {
                    let status = match error {
                        AuthError::PlanUsageDenied => Status::PlanUsageDenied,
                        AuthError::LimitReached => Status::LimitReached,
                        _ => return Err(error),
                    };
                    device.active_mut().unwrap().status = status;
                    save(store, device)?;
                    return Err(error);
                }
            }
        }
    }
    fn revoke(&self, p: &Profile, allow: &dyn Fn() -> Result<()>) -> Result<()> {
        #[derive(Deserialize)]
        struct Discovery {
            issuer: String,
            revocation_endpoint: Url,
        }
        self.lease.check()?;
        let doc: Discovery = json(checked(
            self.http
                .get(format!(
                    "{}/.well-known/openid-configuration",
                    self.authority
                ))
                .send(),
        )?)?;
        if doc.issuer != ISSUER
            || doc.revocation_endpoint.origin()
                != Url::parse(&self.authority)
                    .map_err(|_| AuthError::Identity)?
                    .origin()
            || !doc.revocation_endpoint.username().is_empty()
            || doc.revocation_endpoint.password().is_some()
        {
            return Err(AuthError::Identity);
        }
        allow()?;
        let response = checked(
            self.http
                .post(doc.revocation_endpoint)
                .form(&[
                    ("token", p.tokens.refresh.as_str()),
                    ("token_type_hint", "refresh_token"),
                    ("client_id", &p.client),
                ])
                .send(),
        )?;
        if response.status().as_u16() != 200 {
            return Err(AuthError::Temporary);
        }
        Ok(())
    }
    fn disconnect(
        &self,
        store: &mut impl CredentialStore,
        device: &mut Device,
        allow: &dyn Fn() -> Result<()>,
    ) -> Result<ChatGptSessionSummary> {
        allow()?;
        let confirmed = match device
            .active_profile()
            .filter(|p| !p.tokens.refresh.is_empty())
        {
            Some(profile) => {
                let mut result = self.revoke(profile, allow);
                if matches!(result, Err(AuthError::Temporary)) {
                    std::thread::sleep(Duration::from_millis(300));
                    result = self.revoke(profile, allow);
                }
                match result {
                    Err(error @ (AuthError::PermissionDenied | AuthError::Unauthenticated)) => {
                        return Err(error);
                    }
                    _ => Some(result.is_ok()),
                }
            }
            None => None,
        };
        let permission = allow();
        if confirmed != Some(true) {
            permission?;
        }
        device.sign_out();
        if confirmed == Some(true) {
            // Reconcile a confirmed remote revocation even if permission ended
            // while the provider processed it.
            save(store, device)?;
            permission?;
        } else {
            save_checked(store, device, allow)?;
        }
        let mut summary = device.summary();
        summary.remote_revocation_confirmed = confirmed;
        Ok(summary)
    }
}

#[cfg(test)]
pub(crate) struct TestRoutes {
    dir: std::path::PathBuf,
    user: String,
    permission: String,
    models: String,
    token: String,
    pub(crate) responses: String,
}

enum AppSession {
    Verify(SessionProof),
    Resume(Lease),
}

async fn authorized<R: tauri::Runtime, T: Send + 'static>(
    app: tauri::AppHandle<R>,
    session: AppSession,
    organization_id: String,
    action: &'static str,
    operation: impl FnOnce(&Api, &std::path::Path, &dyn Fn() -> Result<()>) -> Result<T>
    + Send
    + 'static,
) -> Result<T> {
    let organization_id =
        Uuid::parse_str(&organization_id).map_err(|_| AuthError::PermissionDenied)?;
    tauri::async_runtime::spawn_blocking(move || {
        let http = http_client()?;
        let (user, permission) = (USER_ENDPOINT, AI_PERMISSION_ENDPOINT);
        #[cfg(test)]
        let routes = app.try_state::<TestRoutes>();
        #[cfg(test)]
        let (user, permission) = routes.as_ref().map_or((user, permission), |r| {
            (r.user.as_str(), r.permission.as_str())
        });
        let lease = match session {
            AppSession::Verify(proof) => app.state::<AppGate>().verify(proof, &http, user)?,
            AppSession::Resume(lease) => {
                lease.check()?;
                lease
            }
        };
        let api = Api::authenticated(http, lease);
        let dir = app
            .path()
            .app_local_data_dir()
            .map_err(|_| AuthError::Vault)?;
        #[cfg(test)]
        let (api, dir) = match routes.as_ref() {
            Some(r) => (
                Api {
                    models: r.models.clone(),
                    token: r.token.clone(),
                    ..api
                },
                r.dir.clone(),
            ),
            None => (api, dir),
        };
        let allow = || {
            api.lease
                .require_ai(&api.http, permission, organization_id, action)
        };
        allow()?;
        let result = operation(&api, &dir, &allow)?;
        api.lease.check()?;
        Ok(result)
    })
    .await
    .map_err(|_| AuthError::Temporary)?
}

// Only the inter-process vault lock is held across OpenAI requests. Logout
// never needs that lock and can invalidate a pending browser flow.
fn with_device<T>(
    dir: &std::path::Path,
    owner: Uuid,
    operation: impl FnOnce(&mut UserVault<'_, OsVault>, &mut Device) -> Result<T>,
) -> Result<T> {
    LockedDevice::open(dir, owner)?.apply(operation)
}

// The file lock binds model discovery, the bearer used by Responses, and
// persistence of a provider failure to one active profile across processes.
struct LockedDevice {
    _lock: File,
    owner: Uuid,
    device: Device,
}
impl LockedDevice {
    fn open(dir: &std::path::Path, owner: Uuid) -> Result<Self> {
        fs::create_dir_all(dir).map_err(|_| AuthError::Vault)?;
        let lock = File::options()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(dir.join(format!("chatgpt-{owner}.lock")))
            .map_err(|_| AuthError::Vault)?;
        lock.try_lock().map_err(|e| match e {
            fs::TryLockError::WouldBlock => AuthError::Busy,
            _ => AuthError::Vault,
        })?;
        // The legacy device-wide snapshot has no verified owner. Each user starts
        // independently and can only load or select their own registered profiles.
        let mut vault = OsVault;
        let mut store = UserVault {
            inner: &mut vault,
            owner,
        };
        let device = match load(&store)? {
            Some(d) => d,
            None => {
                let d = Device::new();
                save(&mut store, &d)?;
                d
            }
        };
        Ok(Self {
            _lock: lock,
            owner,
            device,
        })
    }
    fn apply<T>(
        &mut self,
        operation: impl FnOnce(&mut UserVault<'_, OsVault>, &mut Device) -> Result<T>,
    ) -> Result<T> {
        let mut vault = OsVault;
        operation(
            &mut UserVault {
                inner: &mut vault,
                owner: self.owner,
            },
            &mut self.device,
        )
    }
}

static LOGIN_PROGRESS: LoginProgress = LoginProgress(std::sync::Mutex::new(None));

#[derive(Default)]
struct LoginProgress(std::sync::Mutex<Option<(Uuid, ChatGptSessionSummary)>>);
struct PendingLogin<'a>(&'a LoginProgress);

impl LoginProgress {
    fn begin(
        &self,
        session_id: Uuid,
        mut summary: ChatGptSessionSummary,
    ) -> Result<PendingLogin<'_>> {
        let mut current = self.0.lock().map_err(|_| AuthError::Temporary)?;
        if current.is_some() {
            return Err(AuthError::Busy);
        }
        summary.status = Status::Connecting;
        *current = Some((session_id, summary));
        Ok(PendingLogin(self))
    }
    fn snapshot(&self, session_id: Uuid) -> Result<Option<ChatGptSessionSummary>> {
        Ok(self
            .0
            .lock()
            .map_err(|_| AuthError::Temporary)?
            .as_ref()
            .filter(|(sid, _)| *sid == session_id)
            .map(|(_, s)| s.clone()))
    }
}
impl Drop for PendingLogin<'_> {
    fn drop(&mut self) {
        self.0.0.lock().unwrap_or_else(|e| e.into_inner()).take();
    }
}

#[tauri::command]
pub async fn chatgpt_session(
    app: tauri::AppHandle,
    proof: SessionProof,
    organization_id: String,
) -> Result<ChatGptSessionSummary> {
    authorized(
        app,
        AppSession::Verify(proof),
        organization_id,
        "read",
        |api, dir, _| {
            if let Some(summary) = LOGIN_PROGRESS.snapshot(api.lease.id)? {
                return Ok(summary);
            }
            with_device(dir, api.lease.user_id, |store, device| {
                api.refresh(store, device, false)?;
                Ok(device.summary())
            })
        },
    )
    .await
}
#[tauri::command]
pub async fn chatgpt_sign_in(
    app: tauri::AppHandle,
    proof: SessionProof,
    organization_id: String,
    profile_id: Option<String>,
    new_account: Option<bool>,
    consent: Option<bool>,
) -> Result<ChatGptSessionSummary> {
    authorized(
        app,
        AppSession::Verify(proof),
        organization_id,
        "operate",
        move |api, dir, allow| {
            with_device(dir, api.lease.user_id, |store, device| {
                let _pending = LOGIN_PROGRESS.begin(api.lease.id, device.summary())?;
                api.sign_in(
                    store,
                    device,
                    profile_id,
                    new_account.unwrap_or(false),
                    consent.unwrap_or(false),
                    allow,
                )
            })
        },
    )
    .await
}
#[tauri::command]
pub async fn chatgpt_disconnect(
    app: tauri::AppHandle,
    proof: SessionProof,
    organization_id: String,
) -> Result<ChatGptSessionSummary> {
    authorized(
        app,
        AppSession::Verify(proof),
        organization_id,
        "operate",
        |api, dir, allow| {
            with_device(dir, api.lease.user_id, |store, device| {
                api.disconnect(store, device, allow)
            })
        },
    )
    .await
}
pub(crate) struct InferenceAccess {
    pub(crate) lease: Lease,
    pub(crate) token: Zeroizing<String>,
    device: LockedDevice,
}

impl InferenceAccess {
    pub(crate) async fn renew<R: tauri::Runtime>(
        mut self,
        app: tauri::AppHandle<R>,
        organization_id: String,
        model: String,
    ) -> Result<Self> {
        authorized(
            app,
            AppSession::Resume(self.lease.clone()),
            organization_id,
            "operate",
            move |api, _, allow| {
                self.token = self.device.apply(|store, device| {
                    let catalog = api.catalog_with_refresh(store, device, true)?;
                    Api::selected_model_token(device, &model, &catalog)
                })?;
                allow()?;
                Ok(self)
            },
        )
        .await
    }

    pub(crate) async fn finish<T>(self, result: Result<T>) -> Result<T> {
        let status = match &result {
            Ok(_)
                if self
                    .device
                    .device
                    .active_profile()
                    .is_some_and(|p| p.inference_limited) =>
            {
                Status::Connected
            }
            Err(AuthError::LimitReached) => Status::LimitReached,
            Err(AuthError::ReconnectRequired) => Status::ReconnectRequired,
            Err(AuthError::PlanUsageDenied) => Status::PlanUsageDenied,
            _ => return result,
        };
        let mut locked = self.device;
        tauri::async_runtime::spawn_blocking(move || {
            locked.apply(|store, device| {
                let profile = device.active_mut().ok_or(AuthError::Disconnected)?;
                if status == Status::ReconnectRequired {
                    profile.mark_revoked();
                } else {
                    profile.status = status;
                    match status {
                        Status::LimitReached => profile.inference_limited = true,
                        Status::Connected => profile.inference_limited = false,
                        _ => {}
                    }
                }
                save(store, device)
            })
        })
        .await
        .map_err(|_| AuthError::Temporary)??;
        result
    }
}

pub(crate) async fn inference_access<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    proof: SessionProof,
    organization_id: String,
    expected_profile: String,
    model: String,
    retry_after_limit: bool,
) -> Result<InferenceAccess> {
    authorized(
        app,
        AppSession::Verify(proof),
        organization_id,
        "operate",
        move |api, dir, allow| {
            let mut device = LockedDevice::open(dir, api.lease.user_id)?;
            let token = device.apply(|store, d| {
                d.require_profile(&expected_profile)?;
                api.inference_token(store, d, &model, retry_after_limit)
            })?;
            allow()?;
            Ok(InferenceAccess {
                lease: api.lease.clone(),
                token,
                device,
            })
        },
    )
    .await
}

#[tauri::command]
pub async fn chatgpt_list_models(
    app: tauri::AppHandle,
    proof: SessionProof,
    organization_id: String,
    expected_active_profile_id: Option<String>,
    recover_limit: Option<bool>,
) -> Result<Vec<ChatGptModel>> {
    let recover = recover_limit.unwrap_or(false);
    authorized(
        app,
        AppSession::Verify(proof),
        organization_id,
        if recover { "operate" } else { "read" },
        move |api, dir, _| {
            with_device(dir, api.lease.user_id, |store, device| {
                if let Some(id) = &expected_active_profile_id {
                    device.require_profile(id)?;
                }
                if recover {
                    if expected_active_profile_id.is_none() {
                        return Err(AuthError::ProfileChanged);
                    }
                    api.fetch_catalog(store, device)
                } else {
                    api.list_models(store, device)
                }
            })
        },
    )
    .await
}
#[cfg(test)]
mod tests {
    use super::*;
    fn test_api() -> Api {
        Api::authenticated(http_client().unwrap(), Lease::fixture())
    }
    use serde_json::json;
    use std::collections::HashMap;

    #[test]
    fn pkce_and_authorization_bind_the_browser_to_one_installation_and_attempt() {
        assert_eq!(
            challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
        let a = Attempt::new(12345).unwrap();
        let b = Attempt::new(12346).unwrap();
        let url = a.authorize("host", None, false);
        let q = url.query_pairs().collect::<HashMap<_, _>>();
        assert_eq!(url.path(), "/api/accounts/authorize");
        assert_eq!(q["client_id"], "dynamic_agent_client");
        assert_eq!(q["ext_agent_host_id"], "host");
        assert_eq!(q["redirect_uri"], "http://127.0.0.1:12345/auth/callback");
        assert_eq!(q["code_challenge"], challenge(&a.verifier));
        assert_eq!(q["code_challenge_method"], "S256");
        assert_eq!(q["resource"], "https://api.openai.com/v1");
        assert!(q["scope"].contains("chatgpt.tokens.use.direct"));
        assert_ne!(a.state, b.state);
        assert_ne!(a.nonce, b.nonce);
        assert_ne!(a.nonce, a.state);
        assert_ne!(a.verifier, b.verifier);
        assert!(!url.as_str().contains(a.verifier.as_str()));
    }

    #[test]
    fn callback_rejects_wrong_state_duplicate_parameters_and_replay() {
        let mut a = Attempt::new(12345).unwrap();
        let valid = format!(
            "/auth/callback?code=code&client_id=oaiapp_test&state={}",
            a.state
        );
        for bad in [
            valid.replace(&a.state, "wrong"),
            format!("{valid}&state=again"),
            valid.replace("/auth/", "/other/"),
        ] {
            assert!(a.callback(&bad, None).is_err());
        }
        assert!(a.callback(&valid, None).is_ok());
        assert!(a.callback(&valid, None).is_err());
    }

    #[test]
    fn returning_callback_only_accepts_the_selected_client_and_honors_denial() {
        let mut a = Attempt::new(1).unwrap();
        let path = format!("/auth/callback?state={}&code=c", a.state);
        assert!(a.callback(&path, None).is_err());
        assert!(
            a.callback(&format!("{path}&client_id=other"), Some("registered"))
                .is_err()
        );
        assert_eq!(
            a.callback(&path, Some("registered")).unwrap().1,
            "registered"
        );
        let mut a = Attempt::new(1).unwrap();
        let denied = format!(
            "/auth/callback?state={}&error=access_denied&code=ignored",
            a.state
        );
        assert!(matches!(a.callback(&denied, None), Err(AuthError::Denied)));
        assert!(a.callback(&denied, None).is_err());
    }

    #[test]
    fn oidc_binds_signed_identity_to_nonce_issuer_audience_and_lifetime() {
        let keys = serde_json::from_str(TEST_JWKS).unwrap();
        let verify =
            |jwt, client, nonce| verify_identity(jwt, &keys, client, IdentityCheck::SignIn(nonce));
        assert_eq!(
            verify(TEST_JWT, "oaiapp_test", "fresh").unwrap().sub,
            "account"
        );
        assert!(verify(TEST_JWT, "other", "fresh").is_err());
        assert!(verify(TEST_JWT, "oaiapp_test", "old").is_err());
        assert!(verify(TEST_EXPIRED, "oaiapp_test", "fresh").is_err());
        assert!(verify(TEST_ISSUER, "oaiapp_test", "fresh").is_err());
        let forged = format!("{TEST_JWT}x");
        assert!(
            verify_identity(
                &forged,
                &keys,
                "oaiapp_test",
                IdentityCheck::SignIn("fresh")
            )
            .is_err()
        );
    }

    #[derive(Default)]
    struct MemoryVault(HashMap<String, Vec<u8>>);
    impl CredentialStore for MemoryVault {
        fn read(&self, name: &str) -> Result<Option<Vec<u8>>> {
            Ok(self.0.get(name).cloned())
        }
        fn write(&mut self, name: &str, bytes: &[u8]) -> Result<()> {
            assert!(bytes.len() <= 2560);
            self.0.insert(name.to_owned(), bytes.to_owned());
            Ok(())
        }
    }
    fn connected() -> Device {
        let mut device = Device::new();
        let registration = device.register("oaiapp_test");
        let identity = Identity {
            sub: "account".into(),
            email: Some("ana@example.com".into()),
            ..Default::default()
        };
        let grant: TokenReply = serde_json::from_value(json!({
            "access_token":"private-access", "refresh_token":"private-refresh", "id_token":"private-id",
            "scope":"openid resource.invoke chatgpt.tokens.use.direct", "expires_in":3600, "token_type":"Bearer"
        })).unwrap();
        device.connect(&registration, identity, grant, 100).unwrap();
        device
    }

    #[test]
    fn inference_rechecks_visible_models_with_the_active_devices_bearer() {
        let server = Server::http("127.0.0.1:0").unwrap();
        let api = Api {
            models: format!("http://{}/models", server.server_addr()),
            ..test_api()
        };
        let worker = std::thread::spawn(move || {
            for _ in 0..2 {
                let request = next_request(&server);
                assert!(
                    request
                        .headers()
                        .iter()
                        .any(|h| h.field.equiv("Authorization")
                            && h.value.as_str() == "Bearer private-access")
                );
                request.respond(tiny_http::Response::from_string(r#"{"models":[{"slug":"allowed","display_name":"Allowed","visibility":"list"},{"slug":"hidden","display_name":"Hidden","visibility":"hide"}]}"#)).unwrap();
            }
        });
        let mut vault = MemoryVault::default();
        let mut device = connected();
        device.active_mut().unwrap().expires = now() + 600;
        assert!(matches!(
            api.inference_token(&mut vault, &mut device, "hidden", false),
            Err(AuthError::ModelUnavailable)
        ));
        assert_eq!(
            &**api
                .inference_token(&mut vault, &mut device, "allowed", false)
                .unwrap(),
            "private-access"
        );
        worker.join().unwrap();
    }

    #[test]
    fn ordinary_inference_preserves_quota_during_identity_rotation_and_catalog_limit() {
        let (api, server) = local_provider();
        drop(server);
        let mut store = MemoryVault::default();
        let mut device = connected();
        let p = device.active_mut().unwrap();
        p.inference_limited = true;
        p.pending_identity_check = true;
        p.status = Status::ReconnectRequired;
        assert!(matches!(
            api.inference_token(&mut store, &mut device, "eligible", false),
            Err(AuthError::LimitReached)
        ));
        let p = device.active_mut().unwrap();
        p.inference_limited = false;
        p.pending_identity_check = false;
        p.status = Status::LimitReached;
        assert!(matches!(
            api.inference_token(&mut store, &mut device, "eligible", false),
            Err(AuthError::LimitReached)
        ));
    }

    mod inference_command;

    #[test]
    fn serialized_session_and_model_catalog_have_only_public_fields() {
        let device = connected();
        let value = serde_json::to_value(device.summary()).unwrap();
        assert_eq!(value["status"], "connected");
        assert_eq!(value["email"], "ana@example.com");
        assert_eq!(value["planUsageEnabled"], true);
        for secret in [
            "private-access",
            "private-refresh",
            "private-id",
            "oaiapp_test",
            &device.host,
        ] {
            assert!(!value.to_string().contains(secret));
        }
        let models = visible_models(
            serde_json::from_value(json!({"models":[
                {"slug":"z","display_name":"Z","visibility":"list","token":"private"},
                {"slug":"hide","display_name":"H","visibility":"hide"},
                {"slug":"a","display_name":"A","visibility":"list"}
            ]}))
            .unwrap(),
        );
        assert_eq!(
            serde_json::to_value(models).unwrap(),
            json!([{"slug":"z","displayName":"Z"},{"slug":"a","displayName":"A"}])
        );
    }

    #[test]
    fn vault_round_trip_supports_large_tokens_and_an_interrupted_rotation() {
        let mut device = connected();
        device.active_mut().unwrap().tokens.access = "sensitive".repeat(1200);
        let mut vault = MemoryVault::default();
        save(&mut vault, &device).unwrap();
        let old_head = vault.read("head").unwrap().unwrap();
        let saved = load(&vault).unwrap().unwrap();
        assert_eq!(saved.active_profile().unwrap().tokens.access.len(), 10800);
        assert_eq!(saved.host, device.host);
        assert!(
            !vault
                .0
                .values()
                .any(|bytes| bytes.windows(9).any(|w| w == b"sensitive"))
        );
        device.active_mut().unwrap().tokens.access = "replacement".into();
        save(&mut vault, &device).unwrap();
        vault.write("head", &old_head).unwrap(); // Simulate failure before the atomic head write.
        assert_eq!(
            load(&vault)
                .unwrap()
                .unwrap()
                .active_profile()
                .unwrap()
                .tokens
                .access
                .len(),
            10800
        );
    }

    #[test]
    fn user_vault_preserves_profiles_for_the_owner_and_never_claims_legacy_accounts() {
        let alice = Uuid::new_v4();
        let bob = Uuid::new_v4();
        let mut native = MemoryVault::default();
        let legacy = connected();
        save(&mut native, &legacy).unwrap();
        let mut alice_vault = UserVault {
            inner: &mut native,
            owner: alice,
        };
        assert!(
            load(&alice_vault).unwrap().is_none(),
            "unowned legacy profile is private"
        );
        let alice_device = connected();
        let alice_profile = alice_device.active.clone().unwrap();
        save(&mut alice_vault, &alice_device).unwrap();

        let mut bob_vault = UserVault {
            inner: &mut native,
            owner: bob,
        };
        assert!(
            load(&bob_vault).unwrap().is_none(),
            "another user cannot load the snapshot"
        );
        let mut bob_device = Device::new();
        assert!(matches!(
            test_api().sign_in(
                &mut bob_vault,
                &mut bob_device,
                Some(alice_profile),
                false,
                false,
                &|| Ok(())
            ),
            Err(AuthError::Identity)
        ));
        save(&mut bob_vault, &bob_device).unwrap();

        let alice_vault = UserVault {
            inner: &mut native,
            owner: alice,
        };
        let restored = load(&alice_vault).unwrap().unwrap();
        assert_eq!(restored.active, alice_device.active);
        assert_eq!(
            restored.active_profile().unwrap().tokens.access,
            "private-access"
        );
        assert_eq!(restored.summary().email.as_deref(), Some("ana@example.com"));
        assert_eq!(load(&native).unwrap().unwrap().active, legacy.active);
    }

    #[test]
    fn refresh_rotates_tokens_and_derives_permission_from_the_new_grant() {
        let mut device = connected();
        let p = device.active_mut().unwrap();
        assert!(!p.needs_refresh(110));
        assert!(p.needs_refresh(3700));
        let reply = serde_json::from_value(json!({
            "access_token":"next-access","refresh_token":"next-refresh","token_type":"Bearer","expires_in":3600,"scope":"openid"
        })).unwrap();
        p.apply_refresh(reply, 3700).unwrap();
        assert_eq!(p.tokens.refresh, "next-refresh");
        assert_eq!(p.tokens.access, "next-access");
        assert!(!p.needs_refresh(3800));
        assert_eq!(
            serde_json::to_value(device.summary()).unwrap()["status"],
            "planUsageDenied"
        );
    }

    #[test]
    fn disconnect_clears_tokens_and_retains_registration_and_host() {
        let mut d = connected();
        let host = d.host.clone();
        d.sign_out();
        let mut vault = MemoryVault::default();
        save(&mut vault, &d).unwrap();
        let d = load(&vault).unwrap().unwrap();
        assert_eq!(
            serde_json::to_value(d.summary()).unwrap()["status"],
            "disconnected"
        );
        assert_eq!(d.host, host);
        assert_eq!(d.profiles[0].client, "oaiapp_test");
        assert!(d.profiles[0].tokens.access.is_empty());
        assert!(d.profiles[0].tokens.refresh.is_empty());
        assert!(d.profiles[0].tokens.id.is_empty());
    }
    #[test]
    fn listener_ignores_unrelated_requests_and_returns_the_matching_callback() {
        let (server, mut attempt) = listener().unwrap();
        let redirect = attempt.redirect.clone();
        let state = attempt.state.clone();
        let worker =
            std::thread::spawn(move || wait_callback(&server, &mut attempt, None, || Ok(())));
        let client = test_api().http;
        assert!(
            !client
                .get(format!("{redirect}?state=wrong"))
                .send()
                .unwrap()
                .status()
                .is_success()
        );
        let response = client
            .get(format!(
                "{redirect}?state={state}&code=secret-code&client_id=issued"
            ))
            .send()
            .unwrap();
        assert!(response.status().is_success());
        assert!(!response.text().unwrap().contains("secret-code"));
        assert_eq!(
            worker.join().unwrap().unwrap(),
            ("secret-code".into(), "issued".into())
        );
    }

    #[test]
    fn refresh_and_catalog_use_the_issued_client_and_rotated_bearer() {
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let root = format!("http://{}", server.server_addr());
        let api = Api {
            token: format!("{root}/token"),
            models: format!("{root}/models"),
            ..test_api()
        };
        let worker = std::thread::spawn(move || {
            let mut request = server
                .recv_timeout(std::time::Duration::from_secs(5))
                .unwrap()
                .unwrap();
            assert_eq!(request.url(), "/token");
            let mut form = String::new();
            request.as_reader().read_to_string(&mut form).unwrap();
            let values = tauri::Url::parse(&format!("https://example.org/?{form}")).unwrap();
            let params = values.query_pairs().collect::<HashMap<_, _>>();
            assert_eq!(params["client_id"], "oaiapp_test");
            assert_eq!(params["resource"], "https://api.openai.com/v1");
            assert_eq!(params["refresh_token"], "private-refresh");
            assert!(!params.contains_key("scope"));
            request.respond(tiny_http::Response::from_string(r#"{"token_type":"Bearer","expires_in":3600,"access_token":"rotated","refresh_token":"replacement"}"#)).unwrap();
            let request = server
                .recv_timeout(std::time::Duration::from_secs(5))
                .unwrap()
                .unwrap();
            assert_eq!(request.url(), "/models");
            assert!(request.headers().iter().any(|h| h.field.equiv("Authorization") && h.value.as_str()=="Bearer rotated"));
            request
                .respond(tiny_http::Response::from_string(r#"{"models":[]}"#))
                .unwrap();
        });
        let mut vault = MemoryVault::default();
        let mut device = connected();
        assert!(api.list_models(&mut vault, &mut device).unwrap().is_empty());
        worker.join().unwrap();
        assert_eq!(
            load(&vault)
                .unwrap()
                .unwrap()
                .active_profile()
                .unwrap()
                .tokens
                .refresh,
            "replacement"
        );
    }

    #[test]
    fn verified_returning_identity_must_match_even_when_email_is_the_same() {
        let mut device = connected();
        let id = device.profiles[0].id.clone();
        let different = Identity {
            sub: "different".into(),
            email: Some("ana@example.com".into()),
            ..Default::default()
        };
        let reply = serde_json::from_value(
            json!({"access_token":"untrusted","expires_in":100,"token_type":"Bearer"}),
        )
        .unwrap();
        assert!(device.connect(&id, different, reply, 100).is_err());
        assert_eq!(
            device.active_profile().unwrap().tokens.access,
            "private-access"
        );
    }

    #[test]
    fn session_reports_connecting_while_the_browser_is_open() {
        let id = Uuid::new_v4();
        let progress = LoginProgress::default();
        assert!(progress.snapshot(id).unwrap().is_none());
        let guard = progress.begin(id, connected().summary()).unwrap();
        let summary = progress
            .snapshot(id)
            .unwrap()
            .expect("pending browser authorization");
        assert_eq!(
            serde_json::to_value(summary).unwrap()["status"],
            "connecting"
        );
        drop(guard);
        assert!(progress.snapshot(id).unwrap().is_none());
    }

    fn local_provider() -> (Api, Server) {
        let server = Server::http(("127.0.0.1", 0)).unwrap();
        let authority = format!("http://{}", server.server_addr());
        let api = Api {
            token: format!("{authority}/token"),
            models: format!("{authority}/models"),
            authority,
            ..test_api()
        };
        (api, server)
    }
    fn next_request(server: &Server) -> tiny_http::Request {
        server
            .recv_timeout(Duration::from_secs(5))
            .unwrap()
            .expect("provider request")
    }
    fn read_form(request: &mut tiny_http::Request) -> HashMap<String, String> {
        let mut form = String::new();
        request.as_reader().read_to_string(&mut form).unwrap();
        Url::parse(&format!("http://example.test/?{form}"))
            .unwrap()
            .query_pairs()
            .into_owned()
            .collect()
    }

    #[test]
    fn code_exchange_uses_issued_client_exact_redirect_and_verifier_then_validates_jwks() {
        let (api, server) = local_provider();
        let mut attempt = Attempt::new(4455).unwrap();
        attempt.nonce = "fresh".into(); // Nonce of the signed test fixture.
        let pkce = challenge(&attempt.verifier);
        let redirect = attempt.redirect.clone();
        let worker = std::thread::spawn(move || {
            let mut req = next_request(&server);
            assert_eq!(req.url(), "/token");
            let form = read_form(&mut req);
            assert_eq!(form["grant_type"], "authorization_code");
            assert_eq!(form["client_id"], "oaiapp_test");
            assert_eq!(form["redirect_uri"], redirect);
            assert_eq!(form["code"], "one-use");
            assert_eq!(form["resource"], RESOURCE);
            assert_eq!(challenge(&form["code_verifier"]), pkce);
            let reply = json!({"id_token":TEST_JWT,"scope":"openid","token_type":"Bearer","access_token":"private","expires_in":3600});
            req.respond(tiny_http::Response::from_string(reply.to_string()))
                .unwrap();
            let req = next_request(&server);
            assert_eq!(req.url(), "/.well-known/jwks.json");
            req.respond(tiny_http::Response::from_string(TEST_JWKS))
                .unwrap();
        });
        let mut store = MemoryVault::default();
        let mut device = Device::new();
        let summary = api
            .complete_sign_in(
                &mut store,
                &mut device,
                &attempt,
                "oaiapp_test",
                "one-use",
                &|| Ok(()),
            )
            .unwrap();
        worker.join().unwrap();
        assert_eq!(
            serde_json::to_value(summary).unwrap()["status"],
            "planUsageDenied"
        );
        assert!(matches!(
            api.list_models(&mut store, &mut device),
            Err(AuthError::PlanUsageDenied)
        ));
        let saved = load(&store).unwrap().unwrap();
        assert_eq!(
            saved.active_profile().unwrap().subject.as_deref(),
            Some("account")
        );
    }

    #[test]
    fn revoke_uses_discovery_and_local_logout_survives_provider_failure() {
        for status in [200, 503] {
            let (api, server) = local_provider();
            let authority = api.authority.clone();
            let worker = std::thread::spawn(move || {
                for _ in 0..if status == 200 { 1 } else { 2 } {
                    let req = next_request(&server);
                    assert_eq!(req.url(), "/.well-known/openid-configuration");
                    let doc = json!({"issuer":ISSUER,"revocation_endpoint":format!("{authority}/revoke")});
                    req.respond(tiny_http::Response::from_string(doc.to_string()))
                        .unwrap();
                    let mut req = next_request(&server);
                    assert_eq!(req.url(), "/revoke");
                    let form = read_form(&mut req);
                    assert_eq!(form["token_type_hint"], "refresh_token");
                    assert_eq!(form["token"], "private-refresh");
                    assert_eq!(form["client_id"], "oaiapp_test");
                    req.respond(tiny_http::Response::empty(status)).unwrap();
                }
            });
            let mut vault = MemoryVault::default();
            let result = api
                .disconnect(&mut vault, &mut connected(), &|| Ok(()))
                .unwrap();
            worker.join().unwrap();
            assert_eq!(result.remote_revocation_confirmed, Some(status == 200));
            let saved = load(&vault).unwrap().unwrap();
            assert!(saved.profiles[0].tokens.refresh.is_empty());
        }
    }

    #[test]
    fn downgrade_during_oauth_exchange_blocks_activation_and_vault_commit() {
        let (api, server) = local_provider();
        let mut attempt = Attempt::new(4455).unwrap();
        attempt.nonce = "fresh".into();
        let allowed = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(true));
        let provider_permission = allowed.clone();
        let worker = std::thread::spawn(move || {
            let req = next_request(&server);
            assert_eq!(req.url(), "/token");
            let reply = json!({"id_token":TEST_JWT,"scope":DIRECT,"token_type":"Bearer","access_token":"new-access","expires_in":3600});
            req.respond(tiny_http::Response::from_string(reply.to_string()))
                .unwrap();
            let req = next_request(&server);
            assert_eq!(req.url(), "/.well-known/jwks.json");
            provider_permission.store(false, std::sync::atomic::Ordering::SeqCst);
            req.respond(tiny_http::Response::from_string(TEST_JWKS))
                .unwrap();
        });
        let mut vault = MemoryVault::default();
        let mut device = connected();
        assert!(matches!(
            api.complete_sign_in(
                &mut vault,
                &mut device,
                &attempt,
                "oaiapp_test",
                "one-use",
                &|| {
                    allowed
                        .load(std::sync::atomic::Ordering::SeqCst)
                        .then_some(())
                        .ok_or(AuthError::PermissionDenied)
                }
            ),
            Err(AuthError::PermissionDenied)
        ));
        worker.join().unwrap();
        assert_eq!(
            device.active_profile().unwrap().tokens.access,
            "private-access"
        );
        assert_eq!(
            load(&vault)
                .unwrap()
                .unwrap()
                .active_profile()
                .unwrap()
                .tokens
                .access,
            "private-access"
        );
    }

    #[test]
    fn reconnect_without_a_profile_id_prefers_the_active_account_over_pending_switch() {
        let mut device = connected();
        let pending = device.register("oaiapp_pending");
        let client = |choice, new| {
            device
                .sign_in_profile(choice, new)
                .unwrap()
                .map(|p| p.client.as_str())
        };
        assert_eq!(client(Some(&pending), false), Some("oaiapp_pending"));
        assert_eq!(client(None, true), None);
        assert_eq!(client(None, false), Some("oaiapp_test"));
        device.active = None;
        assert_eq!(
            device.sign_in_profile(None, false).unwrap().unwrap().client,
            "oaiapp_pending"
        );
    }

    #[test]
    fn downgrade_while_staging_credentials_does_not_publish_the_vault_head() {
        use std::sync::{
            Arc,
            atomic::{AtomicBool, Ordering},
        };
        struct DowngradingVault {
            inner: MemoryVault,
            staging: Arc<AtomicBool>,
            allowed: Arc<AtomicBool>,
        }
        impl CredentialStore for DowngradingVault {
            fn read(&self, name: &str) -> Result<Option<Vec<u8>>> {
                self.inner.read(name)
            }
            fn write(&mut self, name: &str, value: &[u8]) -> Result<()> {
                if self.staging.load(Ordering::SeqCst) && name.starts_with("snapshot-") {
                    self.allowed.store(false, Ordering::SeqCst);
                }
                self.inner.write(name, value)
            }
        }
        let (api, server) = local_provider();
        let armed = Arc::new(AtomicBool::new(false));
        let allowed = Arc::new(AtomicBool::new(true));
        let mut vault = DowngradingVault {
            inner: MemoryVault::default(),
            staging: armed.clone(),
            allowed: allowed.clone(),
        };
        let worker = std::thread::spawn(move || {
            let req = next_request(&server);
            assert_eq!(req.url(), "/token");
            let reply = json!({"id_token":TEST_JWT,"scope":DIRECT,"token_type":"Bearer","access_token":"new-access","expires_in":3600});
            req.respond(tiny_http::Response::from_string(reply.to_string()))
                .unwrap();
            let req = next_request(&server);
            assert_eq!(req.url(), "/.well-known/jwks.json");
            armed.store(true, Ordering::SeqCst);
            req.respond(tiny_http::Response::from_string(TEST_JWKS))
                .unwrap();
        });
        let mut attempt = Attempt::new(4455).unwrap();
        attempt.nonce = "fresh".into();
        let mut device = connected();
        let result = api.complete_sign_in(
            &mut vault,
            &mut device,
            &attempt,
            "oaiapp_test",
            "one-use",
            &|| {
                allowed
                    .load(Ordering::SeqCst)
                    .then_some(())
                    .ok_or(AuthError::PermissionDenied)
            },
        );
        worker.join().unwrap();
        assert!(matches!(result, Err(AuthError::PermissionDenied)));
        assert_eq!(
            load(&vault)
                .unwrap()
                .unwrap()
                .active_profile()
                .unwrap()
                .tokens
                .access,
            "private-access"
        );
    }

    #[test]
    fn downgrade_after_revocation_discovery_blocks_post_and_preserves_vault() {
        let (api, server) = local_provider();
        let allowed = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(true));
        let provider_permission = allowed.clone();
        let authority = api.authority.clone();
        let worker = std::thread::spawn(move || {
            let request = next_request(&server);
            assert_eq!(request.url(), "/.well-known/openid-configuration");
            provider_permission.store(false, std::sync::atomic::Ordering::SeqCst);
            let doc = json!({"issuer":ISSUER,"revocation_endpoint":format!("{authority}/revoke")});
            request
                .respond(tiny_http::Response::from_string(doc.to_string()))
                .unwrap();
            let revocation = server.recv_timeout(Duration::from_millis(500)).unwrap();
            if let Some(request) = revocation {
                request.respond(tiny_http::Response::empty(200)).unwrap();
                panic!("revocation reached the provider after downgrade");
            }
        });
        let mut device = connected();
        let mut vault = MemoryVault::default();
        save(&mut vault, &device).unwrap();
        assert!(matches!(
            api.disconnect(&mut vault, &mut device, &|| {
                allowed
                    .load(std::sync::atomic::Ordering::SeqCst)
                    .then_some(())
                    .ok_or(AuthError::PermissionDenied)
            }),
            Err(AuthError::PermissionDenied)
        ));
        worker.join().unwrap();
        assert_eq!(
            load(&vault)
                .unwrap()
                .unwrap()
                .active_profile()
                .unwrap()
                .tokens
                .refresh,
            "private-refresh"
        );
    }

    #[test]
    fn temporary_refresh_preserves_session_and_terminal_refresh_requires_reconnection() {
        for status in [503, 400] {
            let (api, server) = local_provider();
            let worker = std::thread::spawn(move || {
                next_request(&server)
                    .respond(
                        tiny_http::Response::from_string(
                            r#"{"error":"invalid_grant","error_description":"private-field"}"#,
                        )
                        .with_status_code(status),
                    )
                    .unwrap();
            });
            let mut vault = MemoryVault::default();
            let mut device = connected();
            save(&mut vault, &device).unwrap();
            let result = api.refresh(&mut vault, &mut device, false);
            worker.join().unwrap();
            let saved = load(&vault).unwrap().unwrap();
            if status == 503 {
                assert_eq!(result, Err(AuthError::Temporary));
                assert_eq!(saved.profiles[0].tokens.refresh, "private-refresh");
            } else {
                assert!(result.is_ok());
                assert_eq!(
                    serde_json::to_value(saved.summary()).unwrap()["status"],
                    "reconnectRequired"
                );
                assert!(saved.profiles[0].tokens.refresh.is_empty());
            }
        }
    }

    #[test]
    #[ignore = "requires an unlocked native credential store"]
    fn native_vault_round_trips_binary_data() {
        let name = format!("test-{}", Uuid::new_v4());
        let bytes = (0..2400).map(|i| (i % 256) as u8).collect::<Vec<_>>();
        let mut vault = OsVault;
        assert!(vault.read(&name).unwrap().is_none());
        vault.write(&name, &bytes).unwrap();
        let restored = vault.read(&name).unwrap();
        OsVault::entry(&name).unwrap().delete_credential().unwrap();
        assert_eq!(restored.as_deref(), Some(bytes.as_slice()));
        assert!(vault.read(&name).unwrap().is_none());
    }

    #[test]
    fn review_refresh_resumes_identity_check_after_restart_without_rotating_twice() {
        let (api, server) = local_provider();
        let mut device = connected();
        device.active_mut().unwrap().nonce = Some("fresh".into());
        let mut vault = MemoryVault::default();
        save(&mut vault, &device).unwrap();
        let worker = std::thread::spawn(move || {
            let request = next_request(&server);
            assert_eq!(request.url(), "/token");
            let grant = json!({"access_token":"next","refresh_token":"rotated","id_token":TEST_JWT,"expires_in":3600,"token_type":"Bearer"});
            request
                .respond(tiny_http::Response::from_string(grant.to_string()))
                .unwrap();
            let request = next_request(&server);
            assert_eq!(request.url(), "/.well-known/jwks.json");
            request.respond(tiny_http::Response::empty(503)).unwrap();
            let request = next_request(&server);
            assert_eq!(request.url(), "/.well-known/jwks.json");
            request
                .respond(tiny_http::Response::from_string(TEST_JWKS))
                .unwrap();
            let request = next_request(&server);
            assert_eq!(request.url(), "/models");
            request
                .respond(tiny_http::Response::from_string(r#"{"models":[]}"#))
                .unwrap();
        });
        assert!(matches!(
            api.list_models(&mut vault, &mut device),
            Err(AuthError::Temporary)
        ));
        let mut recovered = load(&vault).unwrap().unwrap();
        let pending = recovered.active_profile().unwrap();
        assert!(pending.status != Status::ReconnectRequired);
        assert!(pending.pending_identity_check);
        assert!(!recovered.summary().plan_usage_enabled);
        assert_eq!(
            recovered.active_profile().unwrap().tokens.refresh,
            "rotated"
        );
        assert!(
            api.list_models(&mut vault, &mut recovered)
                .unwrap()
                .is_empty()
        );
        worker.join().unwrap();
    }

    #[test]
    fn catalog_confirmed_revocation_requires_login_before_another_attempt() {
        let (api, server) = local_provider();
        let worker = std::thread::spawn(move || {
            let req = next_request(&server);
            assert_eq!(req.url(), "/models");
            req.respond(
                tiny_http::Response::from_string(r#"{"code":"token_revoked"}"#)
                    .with_status_code(401),
            )
            .unwrap();
        });
        let mut vault = MemoryVault::default();
        let mut device = connected();
        device.active_mut().unwrap().expires = now() + 3600;
        assert!(matches!(
            api.list_models(&mut vault, &mut device),
            Err(AuthError::ReconnectRequired)
        ));
        worker.join().unwrap();
        let mut persisted = load(&vault).unwrap().unwrap();
        assert!(persisted.active_profile().unwrap().tokens.access.is_empty());
        assert!(matches!(
            api.list_models(&mut vault, &mut persisted),
            Err(AuthError::ReconnectRequired)
        ));
    }

    #[test]
    fn review_second_unauthorized_catalog_preserves_rotated_grant() {
        let (api, server) = local_provider();
        let mut device = connected();
        device.active_mut().unwrap().expires = now() + 3600;
        let mut vault = MemoryVault::default();
        let worker = std::thread::spawn(move || {
            for (path, status, body) in [
                ("/models", 401, r#"{"error":"fixture"}"#),
                (
                    "/token",
                    200,
                    r#"{"access_token":"next","refresh_token":"rotated","expires_in":3600,"token_type":"Bearer"}"#,
                ),
                ("/models", 401, r#"{"error":"fixture"}"#),
            ] {
                let request = next_request(&server);
                assert_eq!(request.url(), path);
                request
                    .respond(tiny_http::Response::from_string(body).with_status_code(status))
                    .unwrap();
            }
        });
        assert!(matches!(
            api.list_models(&mut vault, &mut device),
            Err(AuthError::Temporary)
        ));
        worker.join().unwrap();
        let recovered = load(&vault).unwrap().unwrap();
        assert_eq!(
            serde_json::to_value(recovered.summary()).unwrap()["status"],
            "connected"
        );
        assert_eq!(
            recovered.active_profile().unwrap().tokens.refresh,
            "rotated"
        );
    }

    #[test]
    fn review_browser_arguments_never_include_an_identity_token() {
        let d = connected();
        let url = Attempt::new(3210)
            .unwrap()
            .authorize(&d.host, d.active_profile(), true);
        let params = url.query_pairs().collect::<HashMap<_, _>>();
        assert_eq!(params["client_id"], "oaiapp_test");
        assert!(!params.contains_key("id_token_hint"));
        assert!(
            !url.as_str()
                .contains(&d.active_profile().unwrap().tokens.id)
        );
    }

    #[test]
    fn review_only_bodyless_get_can_complete_callback() {
        let (server, mut attempt) = listener().unwrap();
        let url = format!(
            "{}?code=c&client_id=registered&state={}",
            attempt.redirect, attempt.state
        );
        let worker =
            std::thread::spawn(move || wait_callback(&server, &mut attempt, None, || Ok(())));
        let http = test_api().http;
        assert_eq!(
            http.get(&url).body("x").send().unwrap().status().as_u16(),
            400
        );
        assert_eq!(http.get(&url).send().unwrap().status().as_u16(), 200);
        assert!(worker.join().unwrap().is_ok());
    }

    #[test]
    fn callback_poll_stops_at_the_absolute_deadline_and_on_logout() {
        let until = Instant::now() + Duration::from_millis(30);
        let stalled = || std::io::Result::<()>::Err(ErrorKind::WouldBlock.into());
        assert_eq!(poll_io(until, &|| Ok(()), stalled), Err(AuthError::Timeout));
        let cancelled = || Err(AuthError::Unauthenticated);
        assert_eq!(
            poll_io(Instant::now() + CLIENT_LIFETIME, &cancelled, || panic!(
                "cancelled IO"
            )),
            Err::<(), _>(AuthError::Unauthenticated)
        );
    }
    #[test]
    fn callback_refuses_body_framing_from_headers_alone() {
        let mut attempt = Attempt::new(1).unwrap();
        for framing in [
            "Content-Length: 1",
            "Transfer-Encoding: chunked",
            "Expect: 100-continue",
        ] {
            let head = format!(
                "GET /auth/callback?state={}&code=c&client_id=issued HTTP/1.1\r\nHost: local\r\n{framing}\r\n\r\n",
                attempt.state
            );
            assert_eq!(
                callback_request(
                    &mut head.as_bytes(),
                    "local",
                    Instant::now() + CLIENT_LIFETIME,
                    &|| Ok(()),
                    &mut attempt,
                    None
                ),
                Err(AuthError::Callback)
            );
            assert!(!attempt.consumed);
        }
    }

    #[test]
    fn late_resume_after_jwks_outage_renews_with_the_rotated_credential() {
        let (api, server) = local_provider();
        let mut vault = MemoryVault::default();
        let mut device = connected();
        device.active_mut().unwrap().nonce = Some("fresh".into());
        let provider = std::thread::spawn(move || {
            let mut first = next_request(&server);
            assert_eq!(read_form(&mut first)["refresh_token"], "private-refresh");
            let grant = json!({"access_token":"pending","refresh_token":"first-rotation","id_token":HISTORICAL_JWT,"token_type":"Bearer","expires_in":3600});
            first
                .respond(tiny_http::Response::from_string(grant.to_string()))
                .unwrap();
            let keys = next_request(&server);
            assert_eq!(keys.url(), "/.well-known/jwks.json");
            keys.respond(tiny_http::Response::empty(503)).unwrap();
            let keys = next_request(&server);
            assert_eq!(keys.url(), "/.well-known/jwks.json");
            keys.respond(tiny_http::Response::from_string(HISTORICAL_JWKS))
                .unwrap();
            let mut renewal = next_request(&server);
            assert_eq!(renewal.url(), "/token");
            assert_eq!(read_form(&mut renewal)["refresh_token"], "first-rotation");
            let grant = json!({"access_token":"current","refresh_token":"second-rotation","token_type":"Bearer","expires_in":3600});
            renewal
                .respond(tiny_http::Response::from_string(grant.to_string()))
                .unwrap();
            let models = next_request(&server);
            assert_eq!(models.url(), "/models");
            assert!(models.headers().iter().any(|h| h.field.equiv("Authorization") && h.value.as_str()=="Bearer current"));
            models
                .respond(tiny_http::Response::from_string(r#"{"models":[]}"#))
                .unwrap();
        });
        // The ID token was current at receipt and expires at 1_700_003_600.
        assert_eq!(
            api.refresh_with_clock(&mut vault, &mut device, false, || 1_700_000_100),
            Err(AuthError::Temporary)
        );
        let mut restarted = load(&vault).unwrap().unwrap();
        assert!(restarted.active_profile().unwrap().pending_identity_check);
        assert!(api.list_models(&mut vault, &mut restarted).is_ok());
        provider.join().unwrap();
        let durable = load(&vault).unwrap().unwrap();
        assert_eq!(
            durable.active_profile().unwrap().tokens.refresh,
            "second-rotation"
        );
        assert!(!durable.active_profile().unwrap().pending_identity_check);
    }
    const HISTORICAL_JWT: &str = concat!(
        "eyJhbGciOiJSUzI1NiIsImtpZCI6Imhpc3RvcmljYWwifQ",
        ".",
        "eyJzdWIiOiJhY2NvdW50IiwiaXNzIjoiaHR0cHM6Ly9hdXRoLm9wZW5haS5jb20iLCJhdWQiOiJvYWlhcHBfdGVzdCIsIm5vbmNlIjoiZnJlc2giLCJpYXQiOjE3MDAwMDAwMDAsImV4cCI6MTcwMDAwMzYwMH0",
        ".",
        "RLoFznnCZo98tAwjyZCMc931RmWW6WXlr-1RQIvNZUNR15gVTU-zFuT5VQYVoqesCyaa2fD5xcc6mJJV2U8zk2XModjAoFoysTzOyLxmmvJrY8nE0yLh_A-dENdCxumMR5XZZIE0KcAqb5mLy04a4VaPe2jxlKdtG4AC4iTnxhyy0RspBwZOxOGGdzKVcc9MlY9rMEvNfoCZ8FQdd-s9MHQol4Rnbrqg5R0BUsDIwL01F3NwQ5TxFRoK1WObDjTMAwRGfDRHYDyn8ncgTph0GviFAQojKqrz6PGvP4S9zvrocHo18Rhys9aglaEyJzOxPd6Iudfvcxu-idbALjnjUw"
    );
    const HISTORICAL_JWKS: &str = r#"{"keys": [{"kty": "RSA", "alg": "RS256", "kid": "historical", "e": "AQAB", "n": "q7AdaPO0-PgIFjl7x_8qTbpdiKn-eCf4tWpDELN6Sn3vuZUhy6U8zN989VBrQ2_yY6OZbmVws8ufeHERA76PcgDBxsLTq3QqTiEkNKPZnNq2PaS0lgDtbDY8F3Ql1F373TnvOAO7-u9NybSg1Jxxwt-WWU4natUZsifZnCmUBuEVTAmM-DkNtK_avlc5FjDmQKyq4rOA-SL_H44EI5TpHWmCLogDoOmXw1teQjDD2ulCrDNRxXDQTDcqGtu2XI3_Y-o9jiewZcsRNgugAeisaYmGgtAmwnxR5OTvzDZ_pSMn1JNMn9wSkxALc579ayA9SJz6GX4QwF0_yCnb1guoeQ"}]}"#;
    // Signed synthetic OIDC fixtures. The private test key was discarded.
    const TEST_JWKS: &str = r#"{"keys": [{"kty": "RSA", "alg": "RS256", "kid": "test", "n": "3vjkUce8JI8_vypZIR-EVt39ZtDVnuC0NCS6eSH7O1Zl0LQaj9eV7LnPfOq9cA0vzamJ0YmdtFFkpISYpKGPkazo4mSs2yr4W6UGPr1CrOYqkY3zxgp-fO5dMs7VDah26TlWj19Lf81SPGF_5We2ZstUbV5KgsHEY7c5MTjvRL46QfWi8yo2g-RsVskrAtHN3PP0TEl6rdnHrdfC3Tsny4-1UQmnLx7ZppsaO94RQhwEgwcC7VrYPcNVoUnuRz3NVFl0QJuYYi0sfeDQtZkH042sZFVxqI3iZ2uL3E9is5INXq0H045ePmMa1FFqbFVvTfB-qSFs0uUr7F-DpKnzHw", "e": "AQAB"}]}"#;
    const TEST_JWT: &str = concat!(
        "eyJhbGciOiJSUzI1NiIsImtpZCI6InRlc3QifQ",
        ".",
        "eyJzdWIiOiJhY2NvdW50IiwiaXNzIjoiaHR0cHM6Ly9hdXRoLm9wZW5haS5jb20iLCJhdWQiOiJvYWlhcHBfdGVzdCIsImV4cCI6NDEwMjQ0NDgwMCwiaWF0IjoxNzAwMDAwMDAwLCJub25jZSI6ImZyZXNoIn0",
        ".",
        "00jABnxuDK0ubQJ5qSXeoOiHLtjq4YyhzGl_KxrLE7K-bcmLD5MiFk1AYGyiTyagO0NscNEb7ZkQB05j29hvBrs7HCa0aFf6sCgMQwtjzupC-LFy8l51p4agYkuW7bnXCtk7hxvXJMOpwQgVRzXrzGLw6gVVnaC8eHWml873fWne4CgM7yLJ_W3NfLDKzaAnjOkRgjEumugJ-0P8vaRBvTES5X23b5rA1TaQHqQS14gzuFYx2UDKIvwuXe18jgE-usqGDrY_w5FthgTG2qMNghI4PfruC1w4oqG78RHIb925rpOYRa2yxEsHULab0dJSbMOXatZQEz51k64lfXRkFQ"
    );
    const TEST_EXPIRED: &str = concat!(
        "eyJhbGciOiJSUzI1NiIsImtpZCI6InRlc3QifQ",
        ".",
        "eyJzdWIiOiJhY2NvdW50IiwiaXNzIjoiaHR0cHM6Ly9hdXRoLm9wZW5haS5jb20iLCJhdWQiOiJvYWlhcHBfdGVzdCIsImV4cCI6MTAwLCJpYXQiOjE3MDAwMDAwMDAsIm5vbmNlIjoiZnJlc2gifQ",
        ".",
        "vFRyYXqgfpdlfDmjNiobkFmtoCavGW02igApTl5e4j1c4egdYe9ZKMgQqKt2xv3vuwS7-3jqY0CvpoYXH2kOP_1pZJY1EXJbNgtswVie5_IneFwjWV02EaqveMYO0BRvrNpJL_y_8Mpc5Pf3Yz5j2bjleQfb2maNz8ygKzn0vmSjM9NILN1dSbFmt5BTTqhJ8TSZphYQChditpJWyRwJzhJRgwurNzHS5FUFmsuOvnyeDJNynRQxqVsOFUm9ll8hUlMTe1RQ23C9LnshgoMdkiDEP-oC2GJy1JVJRQhk_Z79wupaLr_xBGn-LAZ2Tw2pCCEf4FQjnuqsoY4GEvQj0Q"
    );
    const TEST_ISSUER: &str = concat!(
        "eyJhbGciOiJSUzI1NiIsImtpZCI6InRlc3QifQ",
        ".",
        "eyJzdWIiOiJhY2NvdW50IiwiaXNzIjoiaHR0cHM6Ly9vdGhlci5leGFtcGxlIiwiYXVkIjoib2FpYXBwX3Rlc3QiLCJleHAiOjQxMDI0NDQ4MDAsImlhdCI6MTcwMDAwMDAwMCwibm9uY2UiOiJmcmVzaCJ9",
        ".",
        "q_irewe0cBNGWZ2V65BywEz7-XD75lKDmo3HAcRUpTxumBykNokvtiUKoRJcAvVPnqx-b8072T78n1VsdLjhQTLQZlR-H_n00eC1m6flRCzgWSTgDJpACnuLOqh1FJW2h5S7PM1ePE7H1GZjZVz5wDBRNmM1CQClqFHglmmYL86840dq5yBwBWpAqshV-X30M-_mSNdTseWdhc9RtvHIMc-vXgDvaMZscm-vJ-IC_yfGfNFRUOzUcMaQtbvOXpd2iv5Bq9FbYUYsEXXlkl9-k1tGy2VSVX6exEpgIQs91hOG_ZwzfAkK3jDXIes1q2URO1Xun3465LV5Yj8PTW07OA"
    );
}
