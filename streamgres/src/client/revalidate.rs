//! The check of an open connection's credentials. A connection is vouched
//! for when it opens; its credentials can stop holding after that (a
//! logout, a removed or deactivated user, an expired token) while its
//! socket stays up, so the query endpoint is asked again at an interval for
//! as long as the connection lives, as zero-cache does it. Only a refusal
//! ends a connection at once: an endpoint that is down says nothing about
//! anyone's credentials, and connections outlive it for a grace.

use std::hash::{Hash, Hasher};
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use super::backend::{Backend, Identity};
use super::connection::vouched;
use crate::log::log_warn;
use crate::stats::Stats;

/// Why a connection may not go on.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Ended {
    /// The query endpoint refused the credentials with 401 or 403.
    Refused { status: u16, message: String },
    /// The query endpoint no longer vouches for the connection's user.
    NotVouched { reason: &'static str },
    /// The query endpoint gave no verdict for the whole grace.
    Unverified,
}

/// How often to ask (zero: never), and how long to go on without a verdict (zero: for
/// ever).
#[derive(Debug, Clone, Copy)]
pub struct Pace {
    pub interval: Duration,
    pub grace: Duration,
}

/// How long after opening a connection is first asked about: somewhere in
/// the interval by a hash of its id, so connections that opened together
/// (after a restart) are not all asked about together.
fn first_check(wsid: &str, interval: Duration) -> Duration {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    wsid.hash(&mut hasher);
    interval.mul_f64((hasher.finish() % 1_000) as f64 / 1_000.0)
}

/// Resolves when the connection `wsid`, opened as `user`, may not go on;
/// never, at an interval of zero.
pub async fn ended(
    backend: &Backend,
    stats: &Stats,
    identity: &Identity,
    user: Option<&str>,
    wsid: &str,
    pace: Pace,
) -> Ended {
    if pace.interval.is_zero() {
        return std::future::pending().await;
    }
    let mut known = Instant::now();
    tokio::time::sleep(first_check(wsid, pace.interval)).await;
    loop {
        match backend.vouch(identity).await {
            Ok(answer) => {
                if let Err(reason) = vouched(user, answer) {
                    stats.revalidations_refused.fetch_add(1, Ordering::Relaxed);
                    return Ended::NotVouched { reason };
                }
                stats.revalidations_ok.fetch_add(1, Ordering::Relaxed);
                known = Instant::now();
            }
            Err((Some(status @ (401 | 403)), message)) => {
                stats.revalidations_refused.fetch_add(1, Ordering::Relaxed);
                return Ended::Refused { status, message };
            }
            Err((_, message)) => {
                stats.revalidations_unknown.fetch_add(1, Ordering::Relaxed);
                log_warn!("connection {wsid} could not be revalidated: {message}");
                if !pace.grace.is_zero() && known.elapsed() >= pace.grace {
                    return Ended::Unverified;
                }
            }
        }
        tokio::time::sleep(pace.interval).await;
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::sync::Mutex;

    use axum::Router;
    use axum::http::{HeaderMap, StatusCode};
    use axum::routing::post;
    use serde_json::json;

    use super::super::config::Config;
    use super::*;

    const PACE: Pace = Pace {
        interval: Duration::from_millis(20),
        grace: Duration::from_millis(200),
    };

    /// A backend whose query endpoint gives `answers` in turn, the last one
    /// for ever: a status, and the user a 200 vouches for. With it, the
    /// bearer tokens and bodies it was asked with.
    async fn backend(answers: &[(u16, &str)]) -> (Backend, Arc<Mutex<Vec<(String, String)>>>) {
        let asked = Arc::new(Mutex::new(Vec::new()));
        let seen = asked.clone();
        let answers: Vec<(u16, String)> = answers
            .iter()
            .map(|(status, user)| (*status, (*user).to_owned()))
            .collect();
        let app = Router::new().route(
            "/query",
            post(move |headers: HeaderMap, body: String| async move {
                let mut seen = seen.lock().unwrap();
                let token = headers["authorization"].to_str().unwrap().to_owned();
                seen.push((token, body));
                let (status, user) = &answers[(seen.len() - 1).min(answers.len() - 1)];
                (
                    StatusCode::from_u16(*status).unwrap(),
                    json!({"kind": "QueryResponse", "queries": [], "userID": user}).to_string(),
                )
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/query", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await });
        let config = Config::from_lookup(|name| match name {
            "STREAMGRES_PG_DSN" | "STREAMGRES_MASTER_PG_DSN" => Some("postgresql://db/app".into()),
            "STREAMGRES_QUERY_URL" => Some(url.clone()),
            "STREAMGRES_MUTATE_URL" => Some("http://app/".into()),
            _ => None,
        })
        .unwrap();
        (Backend::new(&config).unwrap(), asked)
    }

    /// The verdict on alice's connection, or `None` when it is still open
    /// after `patience`.
    async fn verdict(backend: &Backend, stats: &Stats, pace: Pace, patience: u64) -> Option<Ended> {
        let identity = Identity {
            token: Some("t".to_owned()),
            ..Identity::default()
        };
        let ended = ended(backend, stats, &identity, Some("alice"), "w", pace);
        tokio::time::timeout(Duration::from_millis(patience), ended)
            .await
            .ok()
    }

    /// Credentials that held and then did not end their connection at the
    /// next check, each check an empty transform with the connection's own
    /// token.
    #[tokio::test]
    async fn refused_credentials_end_their_connection() {
        for refusal in [401, 403] {
            let stats = Stats::default();
            let (backend, asked) = backend(&[(200, "alice"), (200, "alice"), (refusal, "")]).await;
            let ended = verdict(&backend, &stats, PACE, 10_000).await;
            assert!(
                matches!(ended, Some(Ended::Refused { status, .. }) if status == refusal),
                "{ended:?}"
            );
            let call = ("Bearer t".to_owned(), r#"["transform",[]]"#.to_owned());
            assert_eq!(*asked.lock().unwrap(), vec![call; 3]);
            assert_eq!(stats.revalidations_ok.load(Ordering::Relaxed), 2);
            assert_eq!(stats.revalidations_refused.load(Ordering::Relaxed), 1);
        }
    }

    /// An endpoint that vouches for another user than the connection's ends
    /// it too.
    #[tokio::test]
    async fn another_users_credentials_end_the_connection() {
        let stats = Stats::default();
        let (backend, _) = backend(&[(200, "alice"), (200, "bob")]).await;
        let ended = verdict(&backend, &stats, PACE, 10_000).await;
        assert!(matches!(ended, Some(Ended::NotVouched { .. })), "{ended:?}");
    }

    /// Failures of the endpoint end nothing while they are shorter than
    /// the grace.
    #[tokio::test]
    async fn an_endpoint_that_fails_for_a_while_ends_nothing() {
        let pace = Pace {
            grace: Duration::from_secs(60),
            ..PACE
        };
        let stats = Stats::default();
        let (backend, _) = backend(&[(404, ""), (429, ""), (200, "alice")]).await;
        assert_eq!(verdict(&backend, &stats, pace, 500).await, None);
        assert_eq!(stats.revalidations_unknown.load(Ordering::Relaxed), 2);
        assert!(stats.revalidations_ok.load(Ordering::Relaxed) > 0);
    }

    /// Without a verdict for the whole grace the connection ends, unless
    /// the grace is unlimited.
    #[tokio::test]
    async fn a_connection_without_a_verdict_ends_after_the_grace() {
        let stats = Stats::default();
        let (backend, _) = backend(&[(429, "")]).await;
        let started = Instant::now();
        assert_eq!(
            verdict(&backend, &stats, PACE, 10_000).await,
            Some(Ended::Unverified)
        );
        assert!(started.elapsed() >= PACE.grace);

        let unlimited = Pace {
            grace: Duration::ZERO,
            ..PACE
        };
        assert_eq!(verdict(&backend, &stats, unlimited, 500).await, None);
    }

    /// At an interval of zero nothing is asked.
    #[tokio::test]
    async fn an_interval_of_zero_asks_nothing() {
        let off = Pace {
            interval: Duration::ZERO,
            ..PACE
        };
        let (backend, asked) = backend(&[(401, "")]).await;
        assert_eq!(verdict(&backend, &Stats::default(), off, 200).await, None);
        assert!(asked.lock().unwrap().is_empty());
    }

    /// First checks fall inside the interval and are spread over it.
    #[test]
    fn first_checks_are_spread_over_the_interval() {
        let interval = Duration::from_secs(60);
        let mut quarters = [0; 4];
        for n in 0..1_000 {
            let after = first_check(&format!("ws-{n}"), interval);
            assert!(after < interval);
            quarters[(after.as_secs() / 15) as usize] += 1;
        }
        assert!(quarters.iter().all(|count| *count > 150), "{quarters:?}");
    }
}
