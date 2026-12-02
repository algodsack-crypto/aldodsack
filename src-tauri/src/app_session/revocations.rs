//! One bounded OS-vault record, independent of the OpenAI credential snapshot.
use crate::chatgpt_auth::{AuthError, CredentialStore};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs::{self, File},
    path::PathBuf,
    sync::Mutex,
};
use uuid::Uuid;

const ENTRY: &str = "supabase-session-revocations-v1";
const MAX_EXACT: usize = 16;
const MAX_BYTES: usize = 2560; // Windows Credential Manager blob limit.

// Two expiry generations prevent a busy installation from retaining old bits
// indefinitely. A hosted Supabase bearer lasts at most seven days.
const GENERATION_SECONDS: u64 = 8 * 24 * 60 * 60;

#[derive(Default, Clone, PartialEq, Serialize, Deserialize)]
struct Overflow {
    until: u64,
    words: [u64; 32],
}

impl Overflow {
    fn positions(id: Uuid) -> [usize; 4] {
        let digest = ring::digest::digest(&ring::digest::SHA256, id.as_bytes());
        let bytes = digest.as_ref();
        std::array::from_fn(|i| {
            usize::from(u16::from_be_bytes([bytes[2 * i], bytes[2 * i + 1]])) % 2048
        })
    }
    fn contains(&self, positions: &[usize; 4]) -> bool {
        positions
            .iter()
            .all(|&bit| self.words[bit / 64] & (1u64 << (bit % 64)) != 0)
    }
    fn insert(&mut self, id: Uuid, expires: u64) {
        for bit in Self::positions(id) {
            self.words[bit / 64] |= 1u64 << (bit % 64);
        }
        self.until = self.until.max(expires);
    }
    fn merge(&mut self, other: &Self) {
        self.until = self.until.max(other.until);
        for (ours, &theirs) in self.words.iter_mut().zip(&other.words) {
            *ours |= theirs;
        }
    }
}

#[derive(Default, Clone, PartialEq, Serialize, Deserialize)]
pub(super) struct Revocations {
    sessions: HashMap<Uuid, u64>,
    overflow: [Overflow; 2],
}

impl Revocations {
    fn covered_until(&self, id: Uuid) -> u64 {
        let positions = Overflow::positions(id);
        self.overflow
            .iter()
            .filter(|bank| bank.until != 0 && bank.contains(&positions))
            .map(|bank| bank.until)
            .max()
            .unwrap_or(0)
    }
    pub fn blocks(&self, id: Uuid, at: u64) -> bool {
        self.sessions.get(&id).is_some_and(|exp| *exp > at) || self.covered_until(id) > at
    }
    pub fn prune(&mut self, at: u64) {
        self.sessions.retain(|_, expires| *expires > at);
        for bank in &mut self.overflow {
            if bank.until <= at {
                *bank = Overflow::default();
            }
        }
    }
    pub fn block(&mut self, id: Uuid, expires: u64, at: u64) {
        if expires <= at || self.covered_until(id) >= expires {
            return;
        }
        let entry = self.sessions.entry(id).or_default();
        *entry = (*entry).max(expires);
        if self.sessions.len() > MAX_EXACT {
            let (&shortest, &exp) = self
                .sessions
                .iter()
                .min_by_key(|(id, exp)| (**exp, **id))
                .unwrap();
            let generation = ((exp / GENERATION_SECONDS) % 2) as usize;
            self.overflow[generation].insert(shortest, exp);
            self.sessions.remove(&shortest);
        }
    }
    fn merge(&mut self, local: &Self, at: u64) {
        for (ours, theirs) in self.overflow.iter_mut().zip(&local.overflow) {
            if theirs.until > at {
                ours.merge(theirs);
            }
        }
        for (&id, &exp) in &local.sessions {
            self.block(id, exp, at);
        }
    }
}

pub(super) struct Journal {
    vault: Mutex<Box<dyn CredentialStore + Send>>,
    lock_path: Option<PathBuf>,
}

impl Journal {
    pub fn new(vault: impl CredentialStore + Send + 'static, lock_path: Option<PathBuf>) -> Self {
        Self {
            vault: Mutex::new(Box::new(vault)),
            lock_path,
        }
    }

    pub fn synchronize(&self, local: &Revocations, at: u64) -> Result<Revocations, AuthError> {
        let mut vault = self.vault.lock().map_err(|_| AuthError::Vault)?;
        // All production instances take this separate process lock for read/modify/write.
        // Opening a browser or waiting on the OpenAI vault never holds it.
        let _file = if let Some(path) = &self.lock_path {
            fs::create_dir_all(path.parent().ok_or(AuthError::Vault)?)
                .map_err(|_| AuthError::Vault)?;
            let file = File::options()
                .read(true)
                .write(true)
                .create(true)
                .truncate(false)
                .open(path)
                .map_err(|_| AuthError::Vault)?;
            file.lock().map_err(|_| AuthError::Vault)?;
            Some(file)
        } else {
            None
        };
        let saved: Revocations = match vault.read(ENTRY)? {
            None => Revocations::default(),
            Some(bytes) if bytes.len() <= MAX_BYTES => {
                serde_json::from_slice(&bytes).map_err(|_| AuthError::Vault)?
            }
            _ => return Err(AuthError::Vault),
        };
        if saved.sessions.len() > MAX_EXACT {
            return Err(AuthError::Vault);
        }
        let mut updated = saved.clone();
        updated.prune(at);
        updated.merge(local, at);
        if updated != saved {
            let bytes = serde_json::to_vec(&updated).map_err(|_| AuthError::Vault)?;
            if bytes.len() > MAX_BYTES {
                return Err(AuthError::Vault);
            }
            vault.write(ENTRY, &bytes)?;
        }
        Ok(updated)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ordinary_new_sessions_remain_available_after_a_burst_of_logouts() {
        let mut records = Revocations::default();
        for i in 0..160 {
            records.block(Uuid::from_u128(i), 500, 100);
        }
        assert!((0..160).all(|i| records.blocks(Uuid::from_u128(i), 101)));
        let available = (1000..1100)
            .filter(|i| !records.blocks(Uuid::from_u128(*i), 101))
            .count();
        assert!(available >= 96, "only {available} new sessions available");
    }
}
