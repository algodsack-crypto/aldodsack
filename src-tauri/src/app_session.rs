//! Supabase authenticates the bearer; local logout invalidates in-flight work
//! immediately, including calls already waiting for the Auth server.
mod revocations;
use crate::chatgpt_auth::{AuthError, CredentialStore, json, now, transport_error};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use reqwest::blocking::Client;
use revocations::{Journal, Revocations};
use serde::Deserialize;
use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
};
use uuid::Uuid;

// Maximum jwt_exp accepted by the hosted Supabase Auth configuration, plus
// clock skew. Only an unverified logout hint needs this cap.
const MAX_HINT_RETENTION: u64 = 604_800 + 300;
pub const AI_PERMISSION_ENDPOINT: &str =
    "https://hjtdappsrhbxgjzeexdd.supabase.co/rest/v1/rpc/has_permission";
pub const USER_ENDPOINT: &str = "https://hjtdappsrhbxgjzeexdd.supabase.co/auth/v1/user";
#[derive(Deserialize)]
#[cfg_attr(test, derive(Default))]
#[serde(rename_all = "camelCase")]
#[derive(Clone)]
pub struct SessionProof {
    access_token: String,
    publishable_key: String,
}

#[derive(Deserialize)]
struct Claims {
    sub: Uuid,
    session_id: Uuid,
    role: String,
    exp: u64,
}

fn claims(token: &str) -> Option<Claims> {
    if token.len() > 16384 {
        return None;
    }
    let mut parts = token.split('.');
    let (_header, body, _signature) = (parts.next()?, parts.next()?, parts.next()?);
    if parts.next().is_some() {
        return None;
    }
    serde_json::from_slice(&URL_SAFE_NO_PAD.decode(body).ok()?).ok()
}

#[derive(Default)]
struct GateState {
    epoch: u64,
    active: Option<(Uuid, u64)>,
    logged_out: Revocations,
}
#[derive(Clone)]
pub struct AppGate {
    state: Arc<Mutex<GateState>>,
    journal: Arc<Journal>,
}

#[derive(Clone)]
pub struct Lease {
    gate: AppGate,
    epoch: u64,
    pub id: Uuid,
    pub user_id: Uuid,
    expires: u64,
    proof: SessionProof,
}

impl Lease {
    pub fn require_ai(
        &self,
        http: &Client,
        endpoint: &str,
        organization_id: Uuid,
        action: &str,
    ) -> Result<(), AuthError> {
        self.check()?;
        let response = http
            .post(endpoint)
            .header("apikey", &self.proof.publishable_key)
            .bearer_auth(&self.proof.access_token)
            .json(&serde_json::json!({
                "module_name": "ai",
                "action_name": action,
                "org_id": organization_id.to_string(),
            }))
            .send()
            .map_err(transport_error)?;
        self.check()?;
        match response.status().as_u16() {
            200 => {
                let allowed: bool = json(response)?;
                self.check()?;
                allowed.then_some(()).ok_or(AuthError::PermissionDenied)
            }
            403 => Err(AuthError::PermissionDenied),
            401 => Err(AuthError::Unauthenticated),
            _ => Err(AuthError::Temporary),
        }
    }

    pub fn check(&self) -> Result<(), AuthError> {
        let state = self
            .gate
            .state
            .lock()
            .map_err(|_| AuthError::Unauthenticated)?;
        if state.epoch != self.epoch
            || self.expires <= now()
            || state.active.map(|a| a.0) != Some(self.id)
        {
            return Err(AuthError::Unauthenticated);
        }
        Ok(())
    }

    #[cfg(test)]
    pub fn fixture() -> Self {
        let id = Uuid::new_v4();
        let gate = AppGate::default();
        gate.state.lock().unwrap().active = Some((id, u64::MAX));
        Self {
            gate,
            epoch: 0,
            id,
            user_id: id,
            expires: u64::MAX,
            proof: SessionProof::default(),
        }
    }
}

impl AppGate {
    pub fn with_store(vault: impl CredentialStore + Send + 'static, lock_path: PathBuf) -> Self {
        Self::new(Journal::new(vault, Some(lock_path)))
    }
    fn new(journal: Journal) -> Self {
        Self {
            state: Arc::default(),
            journal: Arc::new(journal),
        }
    }
    fn durable_revocations(&self, time: u64) -> Result<Revocations, AuthError> {
        let local = {
            let mut state = self.state.lock().map_err(|_| AuthError::Vault)?;
            state.logged_out.prune(time);
            state.logged_out.clone()
        };
        self.journal.synchronize(&local, time)
    }
    fn revoked(&self, sid: Uuid, time: u64) -> Result<bool, AuthError> {
        Ok(self.durable_revocations(time)?.blocks(sid, time))
    }
    pub fn verify(
        &self,
        proof: SessionProof,
        http: &Client,
        endpoint: &str,
    ) -> Result<Lease, AuthError> {
        let denied = AuthError::Unauthenticated;
        let claims = claims(&proof.access_token).ok_or(denied)?;
        if claims.role != "authenticated"
            || claims.exp <= now()
            || !proof.publishable_key.starts_with("sb_publishable_")
            || proof.publishable_key.len() > 512
        {
            return Err(denied);
        }
        let epoch = {
            let state = self.state.lock().map_err(|_| denied)?;
            if state.logged_out.blocks(claims.session_id, now()) {
                return Err(denied);
            }
            state.epoch
        };
        if self.revoked(claims.session_id, now())? {
            return Err(denied);
        }
        // Claims parsed above can only reject. Supabase validates this exact
        // bearer against the fixed project before a lease can be issued.
        let response = http
            .get(endpoint)
            .header("apikey", &proof.publishable_key)
            .bearer_auth(&proof.access_token)
            .send()
            .map_err(transport_error)?;
        if !response.status().is_success() {
            return Err(if response.status().is_client_error() {
                denied
            } else {
                AuthError::Temporary
            });
        }
        #[derive(Deserialize)]
        struct User {
            id: Uuid,
            #[serde(default)]
            is_anonymous: bool,
        }
        let user: User = json(response)?;
        if user.id != claims.sub || user.is_anonymous || self.revoked(claims.session_id, now())? {
            return Err(denied);
        }
        let mut state = self.state.lock().map_err(|_| denied)?;
        if state.epoch != epoch
            || state.logged_out.blocks(claims.session_id, now())
            || claims.exp <= now()
        {
            return Err(denied);
        }
        if state.active.is_some_and(|(id, _)| id != claims.session_id) {
            state.epoch += 1;
        }
        let expiry = state
            .active
            .filter(|(id, _)| *id == claims.session_id)
            .map_or(claims.exp, |(_, exp)| exp.max(claims.exp));
        state.active = Some((claims.session_id, expiry));
        Ok(Lease {
            gate: self.clone(),
            epoch: state.epoch,
            id: claims.session_id,
            user_id: user.id,
            expires: claims.exp,
            proof,
        })
    }

    fn invalidate(&self, token: Option<&str>) {
        let time = now();
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        state.logged_out.prune(time);
        let supplied = token.and_then(claims).map(|c| {
            (
                c.session_id,
                c.exp.min(time.saturating_add(MAX_HINT_RETENTION)),
            )
        });
        let targeted = state.active.is_none()
            || supplied.is_none()
            || state.active.map(|a| a.0) == supplied.map(|a| a.0);
        let removed = if targeted {
            state.epoch += 1;
            state.active.take()
        } else {
            None
        };
        for (sid, exp) in removed.into_iter().chain(supplied) {
            state.logged_out.block(sid, exp, time);
        }
    }

    fn persist_logout(&self) -> Result<(), AuthError> {
        self.durable_revocations(now()).map(|_| ())
    }

    #[cfg(test)]
    fn logout(&self, token: Option<&str>) -> Result<(), AuthError> {
        self.invalidate(token);
        self.persist_logout()
    }
}

#[tauri::command]
pub async fn app_session_signed_out(
    gate: tauri::State<'_, AppGate>,
    access_token: Option<String>,
) -> Result<(), AuthError> {
    let gate = gate.inner().clone();
    gate.invalidate(access_token.as_deref());
    tauri::async_runtime::spawn_blocking(move || gate.persist_logout())
        .await
        .map_err(|_| AuthError::Vault)?
}

#[cfg(test)]
impl Default for AppGate {
    fn default() -> Self {
        Self::new(Journal::new(tests::TestVault::default(), None))
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
    use serde_json::json;
    use std::collections::HashMap;
    #[derive(Default, Clone)]
    pub(super) struct TestVault(Arc<Mutex<HashMap<String, Vec<u8>>>>);
    impl crate::chatgpt_auth::CredentialStore for TestVault {
        fn read(&self, name: &str) -> Result<Option<Vec<u8>>, AuthError> {
            Ok(self.0.lock().unwrap().get(name).cloned())
        }
        fn write(&mut self, name: &str, bytes: &[u8]) -> Result<(), AuthError> {
            assert!(bytes.len() <= 2560);
            self.0
                .lock()
                .unwrap()
                .insert(name.to_owned(), bytes.to_vec());
            Ok(())
        }
    }
    #[test]
    fn new_gate_rejects_logged_out_bearer_even_if_auth_server_would_accept_it() {
        let storage = TestVault::default();
        let dir = tempfile::tempdir().unwrap();
        let open = || AppGate::with_store(storage.clone(), dir.path().join("revocations.lock"));
        let user = Uuid::new_v4();
        let server = tiny_http::Server::http(("127.0.0.1", 0)).unwrap();
        let url = format!("http://{}/auth/v1/user", server.server_addr());
        let provider = std::thread::spawn(move || {
            while let Some(req) = server
                .recv_timeout(std::time::Duration::from_millis(500))
                .unwrap()
            {
                req.respond(tiny_http::Response::from_string(
                    json!({"id":user}).to_string(),
                ))
                .unwrap();
            }
        });
        let _ = rustls::crypto::ring::default_provider().install_default();
        let http = Client::new();
        // Ordinary sessions can have a lease. A recovery proof is only passed
        // to logout and need never have authorized a native command.
        for previously_authorized in [true, false] {
            let bearer = token(user, Uuid::new_v4());
            let proof = || SessionProof {
                access_token: bearer.clone(),
                publishable_key: "sb_publishable_fixture".into(),
            };
            let gate = open();
            if previously_authorized {
                gate.verify(proof(), &http, &url).unwrap().check().unwrap();
            }
            gate.logout(Some(&bearer)).unwrap();
            drop(gate);
            assert!(matches!(
                open().verify(proof(), &http, &url),
                Err(AuthError::Unauthenticated)
            ));
            assert!(
                storage
                    .0
                    .lock()
                    .unwrap()
                    .values()
                    .all(|v| !v.windows(bearer.len()).any(|w| w == bearer.as_bytes()))
            );
        }
        provider.join().unwrap();
    }
    #[test]
    fn revocations_survive_pressure_and_expired_entries_are_collected() {
        let storage = TestVault::default();
        let dir = tempfile::tempdir().unwrap();
        let open = || AppGate::with_store(storage.clone(), dir.path().join("revocations.lock"));
        let user = Uuid::new_v4();
        let ids: Vec<_> = (0..80).map(|_| Uuid::new_v4()).collect();
        let gate = open();
        for id in &ids {
            gate.logout(Some(&token(user, *id))).unwrap();
        }
        let reopened = open();
        for id in &ids {
            assert!(reopened.revoked(*id, now()).unwrap());
        }
        let stored_size = || {
            storage
                .0
                .lock()
                .unwrap()
                .values()
                .map(Vec::len)
                .sum::<usize>()
        };
        let before = stored_size();
        assert!((1..=2560).contains(&before));
        assert!(!reopened.revoked(ids[0], now() + 600).unwrap());
        assert!(stored_size() < before);
    }

    #[test]
    fn failed_vault_write_blocks_locally_and_can_be_retried() {
        struct FailOnce(TestVault, bool);
        impl CredentialStore for FailOnce {
            fn read(&self, name: &str) -> Result<Option<Vec<u8>>, AuthError> {
                self.0.read(name)
            }
            fn write(&mut self, name: &str, value: &[u8]) -> Result<(), AuthError> {
                if std::mem::take(&mut self.1) {
                    return Err(AuthError::Vault);
                }
                self.0.write(name, value)
            }
        }
        let store = TestVault::default();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("revocations.lock");
        let gate = AppGate::with_store(FailOnce(store.clone(), true), path.clone());
        let sid = Uuid::new_v4();
        let expires = now() + 300;
        gate.state.lock().unwrap().active = Some((sid, expires));
        let lease = Lease {
            gate: gate.clone(),
            id: sid,
            user_id: sid,
            epoch: 0,
            expires,
            proof: SessionProof::default(),
        };
        assert_eq!(gate.logout(None), Err(AuthError::Vault));
        assert_eq!(lease.check(), Err(AuthError::Unauthenticated));
        gate.logout(None).unwrap();
        assert!(
            AppGate::with_store(store, path)
                .revoked(sid, now())
                .unwrap()
        );
    }

    #[test]
    fn concurrent_gate_writers_preserve_both_logouts() {
        let storage = TestVault::default();
        let dir = tempfile::tempdir().unwrap();
        let open = || AppGate::with_store(storage.clone(), dir.path().join("revocations.lock"));
        let ids = [Uuid::new_v4(), Uuid::new_v4()];
        let barrier = std::sync::Barrier::new(2);
        std::thread::scope(|scope| {
            for sid in ids {
                let gate = open();
                let barrier = &barrier;
                scope.spawn(move || {
                    barrier.wait();
                    gate.logout(Some(&token(Uuid::new_v4(), sid))).unwrap();
                });
            }
        });
        let gate = open();
        assert!(ids.into_iter().all(|id| gate.revoked(id, now()).unwrap()));
    }
    #[test]
    fn overflow_does_not_block_an_entire_uuid_prefix() {
        let gate = AppGate::default();
        let user = Uuid::new_v4();
        for i in 1..=33 {
            gate.logout(Some(&token(user, Uuid::from_u128(i)))).unwrap();
        }
        assert!(!gate.revoked(Uuid::from_u128(10_000), now()).unwrap());
    }

    #[test]
    fn unverified_logout_cannot_keep_a_revocation_beyond_the_project_token_lifetime() {
        let gate = AppGate::default();
        let sid = Uuid::new_v4();
        let payload =
            json!({"sub":Uuid::new_v4(),"session_id":sid,"role":"authenticated","exp":u64::MAX});
        let bearer = format!(
            "test.{}.fixture",
            URL_SAFE_NO_PAD.encode(payload.to_string())
        );
        gate.logout(Some(&bearer)).unwrap();
        assert!(gate.revoked(sid, now()).unwrap());
        assert!(!gate.revoked(sid, now() + 8 * 24 * 3600).unwrap());
    }

    fn token(user: Uuid, sid: Uuid) -> String {
        let payload = json!({"sub":user,"session_id":sid,"role":"authenticated","exp":now()+300});
        format!(
            "test.{}.fixture",
            URL_SAFE_NO_PAD.encode(payload.to_string())
        )
    }

    #[test]
    fn delayed_logout_for_previous_account_preserves_new_lease() {
        let lease = Lease::fixture();
        let previous = token(Uuid::new_v4(), Uuid::new_v4());
        lease.gate.logout(Some(&previous)).unwrap();
        assert!(lease.check().is_ok());
    }

    #[test]
    fn logout_during_server_verification_cannot_issue_a_lease() {
        let user = Uuid::new_v4();
        let token = token(user, Uuid::new_v4());
        let proof = SessionProof {
            access_token: token.clone(),
            publishable_key: "sb_publishable_fixture".into(),
        };
        let gate = AppGate::default();
        let verifier = gate.clone();
        let server = tiny_http::Server::http(("127.0.0.1", 0)).unwrap();
        let url = format!("http://{}/auth/v1/user", server.server_addr());
        let worker = std::thread::spawn(move || {
            let _ = rustls::crypto::ring::default_provider().install_default();
            verifier.verify(proof, &Client::new(), &url)
        });
        let request = server
            .recv_timeout(std::time::Duration::from_secs(3))
            .unwrap()
            .unwrap();
        gate.logout(Some(&token)).unwrap();
        request
            .respond(tiny_http::Response::from_string(
                json!({"id":user}).to_string(),
            ))
            .unwrap();
        assert!(matches!(
            worker.join().unwrap(),
            Err(AuthError::Unauthenticated)
        ));
    }

    #[test]
    fn chatgpt_permission_is_rechecked_for_the_verified_bearer_and_exact_organization() {
        let user = Uuid::new_v4();
        let organization = Uuid::new_v4();
        let other_org = Uuid::new_v4();
        let bearer = token(user, Uuid::new_v4());
        let proof = SessionProof {
            access_token: bearer.clone(),
            publishable_key: "sb_publishable_fixture".into(),
        };
        let server = tiny_http::Server::http(("127.0.0.1", 0)).unwrap();
        let root = format!("http://{}", server.server_addr());
        let verifier = std::thread::spawn(move || {
            let next = || {
                server
                    .recv_timeout(std::time::Duration::from_secs(3))
                    .unwrap()
                    .unwrap()
            };
            let request = next();
            assert_eq!(request.url(), "/auth/v1/user");
            request
                .respond(tiny_http::Response::from_string(
                    json!({"id":user}).to_string(),
                ))
                .unwrap();
            for (org, action, allowed) in [
                (organization, "operate", true),
                (organization, "operate", false),
                (organization, "read", true),
                (other_org, "operate", false),
            ] {
                let mut req = next();
                assert_eq!(req.method(), &tiny_http::Method::Post);
                assert_eq!(req.url(), "/rest/v1/rpc/has_permission");
                assert!(req.headers().iter().any(|h| h.field.equiv("authorization")
                    && h.value.as_str() == format!("Bearer {bearer}")));
                assert!(req.headers().iter().any(
                    |h| h.field.equiv("apikey") && h.value.as_str() == "sb_publishable_fixture"
                ));
                let payload: serde_json::Value = serde_json::from_reader(req.as_reader()).unwrap();
                assert_eq!(
                    payload,
                    json!({"module_name":"ai","action_name":action,"org_id":org.to_string()})
                );
                req.respond(tiny_http::Response::from_string(allowed.to_string()))
                    .unwrap();
            }
        });
        let _ = rustls::crypto::ring::default_provider().install_default();
        let client = Client::new();
        let lease = AppGate::default()
            .verify(proof, &client, &format!("{root}/auth/v1/user"))
            .unwrap();
        let rpc = format!("{root}/rest/v1/rpc/has_permission");
        assert_eq!(lease.user_id, user);
        assert_eq!(
            lease.require_ai(&client, &rpc, organization, "operate"),
            Ok(())
        );
        assert_eq!(
            lease.require_ai(&client, &rpc, organization, "operate"),
            Err(AuthError::PermissionDenied)
        );
        assert_eq!(
            lease.require_ai(&client, &rpc, organization, "read"),
            Ok(())
        );
        assert_eq!(
            lease.require_ai(&client, &rpc, other_org, "operate"),
            Err(AuthError::PermissionDenied)
        );
        verifier.join().unwrap();
    }

    #[test]
    fn review_native_gate_checks_remote_user_and_rejects_pre_logout_proof() {
        let gate = AppGate::default();
        let user = Uuid::new_v4();
        let sid = Uuid::new_v4();
        let token = token(user, sid);
        let proof = || SessionProof {
            access_token: token.clone(),
            publishable_key: "sb_publishable_fixture".into(),
        };
        let server = tiny_http::Server::http(("127.0.0.1", 0)).unwrap();
        let url = format!("http://{}/auth/v1/user", server.server_addr());
        let worker = std::thread::spawn(move || {
            for reply in [
                json!({"id":Uuid::new_v4().to_string()}),
                json!({"id":user.to_string(),"is_anonymous":false}),
            ] {
                let request = server
                    .recv_timeout(std::time::Duration::from_secs(3))
                    .unwrap()
                    .unwrap();
                assert_eq!(request.url(), "/auth/v1/user");
                assert!(request.headers().iter().any(
                    |h| h.field.equiv("apikey") && h.value.as_str() == "sb_publishable_fixture"
                ));
                request
                    .respond(tiny_http::Response::from_string(reply.to_string()))
                    .unwrap();
            }
        });
        let _ = rustls::crypto::ring::default_provider().install_default();
        let client = Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap();
        assert!(gate.verify(proof(), &client, &url).is_err());
        let lease = gate
            .verify(proof(), &client, &url)
            .expect("verified application session");
        lease.check().unwrap();
        worker.join().unwrap();
        gate.logout(Some(&token)).unwrap();
        assert_eq!(lease.check(), Err(AuthError::Unauthenticated));
        assert!(matches!(
            gate.verify(proof(), &client, &url),
            Err(AuthError::Unauthenticated)
        ));
    }
}
