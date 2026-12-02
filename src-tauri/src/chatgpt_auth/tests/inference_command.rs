use super::*;

fn invoke_chat(routes: TestRoutes, owner: Uuid, profile: &str, probe: bool) -> serde_json::Value {
    use crate::chatgpt_inference::Requests;
    use tauri::test::{INVOKE_KEY, get_ipc_response, mock_builder, mock_context, noop_assets};
    let app = mock_builder()
        .manage(routes)
        .manage(AppGate::default())
        .manage(Requests::default())
        .invoke_handler(tauri::generate_handler![
            crate::chatgpt_inference::chatgpt_respond
        ])
        .build(mock_context(noop_assets()))
        .unwrap();
    let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    let claims =
        json!({"sub":owner,"session_id":Uuid::new_v4(),"role":"authenticated","exp":now()+300});
    let proof = json!({"accessToken":format!("fixture.{}.fixture",URL_SAFE_NO_PAD.encode(claims.to_string())),"publishableKey":"sb_publishable_fixture"});
    let mut body = json!({"requestId":Uuid::new_v4(),"organizationId":Uuid::new_v4(),"proof":proof,
        "request":{"expectedActiveProfileId":profile,"model":"eligible","messages":[{"role":"user","content":"hello"}]},"events":"__CHANNEL__:2"});
    if probe {
        body["request"]["retryAfterLimit"] = json!(true);
    }
    get_ipc_response(
        &window,
        tauri::webview::InvokeRequest {
            cmd: "chatgpt_respond".into(),
            callback: tauri::ipc::CallbackFn(0),
            error: tauri::ipc::CallbackFn(1),
            url: if cfg!(windows) {
                "http://tauri.localhost"
            } else {
                "tauri://localhost"
            }
            .parse()
            .unwrap(),
            body: tauri::ipc::InvokeBody::Json(body),
            headers: Default::default(),
            invoke_key: INVOKE_KEY.into(),
        },
    )
    .map(|response| response.deserialize::<serde_json::Value>().unwrap())
    .unwrap_or_else(|error| error)
}

fn offline_url() -> String {
    let socket = TcpListener::bind("127.0.0.1:0").unwrap();
    format!("http://{}", socket.local_addr().unwrap())
}

#[test]
fn review_chat_command_offline_during_app_verification() {
    let dir = tempfile::tempdir().unwrap();
    let dead = offline_url();
    let routes = TestRoutes {
        dir: dir.path().into(),
        user: dead.clone(),
        permission: dead.clone(),
        models: dead.clone(),
        token: dead.clone(),
        responses: dead,
    };
    assert_eq!(
        invoke_chat(routes, Uuid::new_v4(), "profile", false),
        "networkOffline"
    );
}

fn seed_profile(dir: &std::path::Path, owner: Uuid) -> String {
    with_device(dir, owner, |store, device| {
        *device = connected();
        device.active_mut().unwrap().expires = now() + 900;
        save(store, device)?;
        Ok(device.active.clone().unwrap())
    })
    .unwrap()
}

fn scripted_chat(
    dir: &std::path::Path,
    owner: Uuid,
    profile: &str,
    probe: bool,
    model_offline: bool,
    mut provider: impl FnMut(&mut tiny_http::Request) -> (u16, String) + Send + 'static,
) -> (serde_json::Value, Vec<String>) {
    let server = std::sync::Arc::new(Server::http("127.0.0.1:0").unwrap());
    let root = format!("http://{}", server.server_addr());
    let routes = TestRoutes {
        dir: dir.into(),
        user: format!("{root}/user"),
        permission: format!("{root}/permission"),
        models: if model_offline {
            offline_url()
        } else {
            format!("{root}/models")
        },
        responses: format!("{root}/responses"),
        token: format!("{root}/token"),
    };
    let listener = server.clone();
    let vault_dir = dir.to_owned();
    let worker = std::thread::spawn(move || {
        let mut paths = Vec::new();
        while let Ok(mut req) = listener.recv() {
            let path = req.url().to_owned();
            let (code, body) = match path.as_str() {
                "/user" => (200, json!({"id":owner}).to_string()),
                "/permission" => (200, "true".into()),
                "/models" => (
                    200,
                    json!({"models":[{"slug":"eligible","display_name":"E","visibility":"list"}]})
                        .to_string(),
                ),
                "/responses" | "/token" => {
                    assert!(matches!(
                        LockedDevice::open(&vault_dir, owner),
                        Err(AuthError::Busy)
                    ));
                    provider(&mut req)
                }
                _ => panic!("unexpected endpoint"),
            };
            paths.push(path);
            req.respond(tiny_http::Response::from_string(body).with_status_code(code))
                .unwrap();
        }
        paths
    });
    let result = invoke_chat(routes, owner, profile, probe);
    server.unblock();
    (result, worker.join().unwrap())
}

const SUCCESS: &str = "data: {\"type\":\"response.output_text.delta\",\"delta\":\"OK\"}\n\ndata: {\"type\":\"response.completed\"}\n\n";

#[test]
#[ignore = "requires an unlocked native credential store"]
fn review_chat_command_binds_profile_and_persists_provider_state() {
    let dir = tempfile::tempdir().unwrap();
    let owner = Uuid::new_v4();
    let profile = seed_profile(dir.path(), owner);
    let call = |expected_profile: &str, model_offline: bool, status: u16, probe: bool| {
        scripted_chat(
            dir.path(),
            owner,
            expected_profile,
            probe,
            model_offline,
            move |req| {
                assert_eq!(req.url(), "/responses");
                match status {
                    200 => (200, SUCCESS.into()),
                    401 => (401, json!({"error":{"code":"token_revoked"}}).to_string()),
                    _ => (status, json!({"error":{"code":"fixture"}}).to_string()),
                }
            },
        )
    };
    let (error, paths) = call("another-profile", false, 429, false);
    assert_eq!(error, "profileChanged");
    assert!(!paths.iter().any(|p| p == "/models" || p == "/responses"));
    assert_eq!(call(&profile, true, 429, false).0, "networkOffline");
    for (status, expected) in [(429, "limitReached"), (401, "reconnectRequired")] {
        assert_eq!(call(&profile, false, status, false).0, expected);
        let summary = with_device(dir.path(), owner, |_, d| Ok(d.summary())).unwrap();
        assert_eq!(serde_json::to_value(summary).unwrap()["status"], expected);
        let (error, paths) = call(&profile, false, status, false);
        assert_eq!(error, expected);
        assert!(!paths.iter().any(|p| p == "/responses" || p == "/models"));
        if status == 429 {
            // Simulate a subsequent successful user-initiated quota recheck via the real catalog.
            let (api, server) = local_provider();
            let worker = std::thread::spawn(move || {
                next_request(&server)
                    .respond(tiny_http::Response::from_string(r#"{"models":[]}"#))
                    .unwrap()
            });
            with_device(dir.path(), owner, |s, d| api.fetch_catalog(s, d)).unwrap();
            worker.join().unwrap();
            assert_eq!(call(&profile, false, 200, false).0, "limitReached");
            assert_eq!(call(&profile, false, 200, true).0, "OK");
            let summary = with_device(dir.path(), owner, |_, d| Ok(d.summary())).unwrap();
            assert_eq!(
                serde_json::to_value(summary).unwrap()["status"],
                "connected"
            );
        }
    }
    let (error, paths) = call(&profile, false, 200, true);
    assert_eq!(error, "reconnectRequired");
    assert!(!paths.iter().any(|p| p == "/responses" || p == "/models"));
}

#[test]
#[ignore = "requires an unlocked native credential store"]
fn chat_command_renews_expired_access_and_only_blocks_terminal_grants() {
    for (resource_code, refresh_status, expected, replay_status, partial) in [
        ("fixture", 200, "OK", Some(200), false),
        ("invalid_token", 200, "OK", Some(200), false),
        ("token_expired", 200, "OK", Some(200), false),
        ("still_unauthorized", 200, "temporary", Some(401), false),
        ("invalid_token", 200, "temporary", Some(401), false),
        ("token_expired", 200, "temporary", None, true),
        ("fixture", 503, "temporary", None, false),
        ("fixture", 401, "temporary", None, false),
        ("invalid_token", 503, "temporary", None, false),
        ("invalid_token", 400, "reconnectRequired", None, false),
        ("token_expired", 400, "reconnectRequired", None, false),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let owner = Uuid::new_v4();
        let profile = seed_profile(dir.path(), owner);
        let mut renewed = false;
        let (result, paths) = scripted_chat(
            dir.path(),
            owner,
            &profile,
            false,
            false,
            move |req| {
                if req.url() == "/token" {
                    assert!(!renewed);
                    let form = read_form(req);
                    assert_eq!(form["grant_type"], "refresh_token");
                    assert_eq!(form["refresh_token"], "private-refresh");
                    renewed = true;
                    let reply = match refresh_status {
                        200 => {
                            json!({"access_token":"fresh","refresh_token":"rotated","expires_in":3600,"token_type":"Bearer"})
                        }
                        400 => json!({"error":"invalid_grant"}),
                        _ => json!({"error":"fixture"}),
                    };
                    return (refresh_status, reply.to_string());
                }
                let bearer = req
                    .headers()
                    .iter()
                    .find(|h| h.field.equiv("Authorization"))
                    .unwrap()
                    .value
                    .as_str();
                if renewed {
                    assert_eq!(bearer, "Bearer fresh");
                    if replay_status == Some(401) {
                        return (401, json!({"error":{"code":resource_code}}).to_string());
                    }
                    return (200, SUCCESS.into());
                }
                assert_eq!(bearer, "Bearer private-access");
                if partial {
                    return (
                        200,
                        format!(
                            "data: {}\n\ndata: {}\n\n",
                            json!({"type":"response.output_text.delta","delta":"partial"}),
                            json!({"type":"error","code":resource_code})
                        ),
                    );
                }
                (401, json!({"error":{"code":resource_code}}).to_string())
            },
        );
        assert_eq!(result, expected, "{resource_code} / {refresh_status}");
        assert_eq!(paths.iter().filter(|p| *p == "/token").count(), 1);
        assert_eq!(
            paths.iter().filter(|p| *p == "/responses").count(),
            1 + usize::from(replay_status.is_some())
        );
        with_device(dir.path(), owner, |_, device| {
            let p = device.active_profile().unwrap();
            let (status, refresh) = match refresh_status {
                400 => (Status::ReconnectRequired, ""),
                200 => (Status::Connected, "rotated"),
                _ => (Status::Connected, "private-refresh"),
            };
            assert!(p.status == status);
            assert_eq!(p.tokens.refresh, refresh);
            Ok(())
        })
        .unwrap();
        if refresh_status == 400 {
            let (result, paths) = scripted_chat(dir.path(), owner, &profile, true, false, |_| {
                panic!("terminal grant reused")
            });
            assert_eq!(result, "reconnectRequired");
            assert!(!paths.iter().any(|p| p == "/models"));
        }
    }
}
