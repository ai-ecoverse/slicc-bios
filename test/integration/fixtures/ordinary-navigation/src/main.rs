use cdp_client::cdp::{Cdp, Transport};
use cdp_client::fetch::{Interception, Pattern};
use cdp_client::net::{ws_connect, ReceiveBudget, Ws};
use serde_json::{json, Value};
use std::cell::RefCell;
use std::rc::Rc;
use std::time::{Duration, Instant};

const BUDGET: Duration = Duration::from_secs(10);

#[derive(Default)]
struct Receipt {
    session: String,
    request: Option<i64>,
    reply: Option<(bool, Instant)>,
    duplicate: bool,
}

struct Observed {
    ws: Ws,
    receipt: Rc<RefCell<Receipt>>,
}

fn success(value: &Value) -> bool {
    value["frameId"].as_str().is_some_and(|id| !id.is_empty())
        && value["errorText"].as_str().unwrap_or("").is_empty()
        && value["isDownload"].as_bool() != Some(true)
}

impl Transport for Observed {
    fn send_text(&mut self, text: &str) -> Result<(), String> {
        self.ws.send_text(text)?;
        let mut r = self.receipt.borrow_mut();
        if !r.session.is_empty() {
            if let Ok(m) = serde_json::from_str::<Value>(text) {
                if m["method"] == "Page.navigate" && m["sessionId"] == r.session {
                    r.duplicate |= r.request.is_some();
                    r.request = m["id"].as_i64();
                }
            }
        }
        Ok(())
    }

    fn recv_text(&mut self, deadline: Instant) -> Result<Option<String>, String> {
        let text = self.ws.recv_text(deadline)?;
        let mut r = self.receipt.borrow_mut();
        if let (Some(id), Some(text)) = (r.request, &text) {
            if let Ok(m) = serde_json::from_str::<Value>(text) {
                if m["id"].as_i64() == Some(id) && m["sessionId"] == r.session {
                    r.duplicate |= r.reply.is_some();
                    r.reply = Some((
                        m.get("error").is_none() && success(&m["result"]),
                        Instant::now(),
                    ));
                }
            }
        }
        Ok(text)
    }
}

fn navigate(
    client: &mut Cdp,
    receipt: &Rc<RefCell<Receipt>>,
    mode: &str,
    url: &str,
) -> Result<(), &'static str> {
    let version = client
        .call("Browser.getVersion", json!({}), None)
        .map_err(|_| "version")?;
    if version.pointer("/slicc/route").and_then(Value::as_str) != Some("extension") {
        return Err("route");
    }
    let tab = client
        .call(
            "Target.createTarget",
            json!({"url":"about:blank", "background":false}),
            None,
        )
        .map_err(|_| "create")?;
    let target = tab["targetId"].as_str().ok_or("target")?;
    let mut owner = Interception::attach(
        client,
        target,
        &[Pattern::request(
            "http://navigation.test/never-requested.css",
        )],
    )
    .map_err(|_| "attach")?;
    let session = owner.session_id().to_owned();
    owner
        .call("Page.enable", json!({}), Some(&session))
        .map_err(|_| "page-enable")?;
    owner
        .call(
            "Network.enable",
            json!({"maxPostDataSize":0}),
            Some(&session),
        )
        .map_err(|_| "network-enable")?;
    receipt.borrow_mut().session = session.clone();
    let deadline = Instant::now() + BUDGET;
    println!("navigation-start");
    let start = owner.events().len();
    let args = json!({"url":url});
    let waited = match mode {
        "notify" => owner.notify("Page.navigate", args, Some(&session)),
        "await" => owner
            .call_for("Page.navigate", args, Some(&session), BUDGET)
            .and_then(|result| {
                if success(&result) {
                    Ok(())
                } else {
                    Err("unsuccessful reply".into())
                }
            }),
        _ => return Err("mode"),
    };
    let mut committed = false;
    let mut loaded = None;
    let mut cursor = start;
    let mut read_error = false;
    loop {
        let events = owner.events();
        for event in events
            .iter()
            .skip(cursor)
            .filter(|m| m["sessionId"] == session)
        {
            if event["method"] == "Page.frameNavigated"
                && event.pointer("/params/frame/parentId").is_none()
            {
                committed = event.pointer("/params/frame/url").and_then(Value::as_str) == Some(url);
            }
            if committed && event["method"] == "Page.loadEventFired" {
                loaded.get_or_insert_with(Instant::now);
            }
        }
        cursor = events.len();
        let answered = receipt.borrow().reply;
        if waited.is_err()
            || answered.is_some_and(|(ok, _)| !ok)
            || (loaded.is_some() && answered.is_some())
            || Instant::now() >= deadline
        {
            break;
        }
        match owner.pump(deadline) {
            Ok(true) => (),
            Ok(false) if Instant::now() < deadline => (),
            Ok(false) => break,
            Err(_) => {
                read_error = true;
                break;
            }
        }
    }
    let r = receipt.borrow();
    let sent = r.request.is_some();
    let reply = r.reply.is_some_and(|(ok, at)| ok && at <= deadline) && !r.duplicate;
    let load = loaded.is_some_and(|at| at <= deadline);
    let returned = waited.is_ok();
    println!("navigation-result sent={sent} returned={returned} reply={reply} load={load}");
    if sent && returned && reply && load && !read_error {
        Ok(())
    } else {
        Err("navigation")
    }
}

fn run() -> Result<(), &'static str> {
    let mode = std::env::args().nth(1).ok_or("mode")?;
    let url = std::env::args().nth(2).ok_or("fixture")?;
    if !url.starts_with("http://navigation.test:") || !url.ends_with("/ordinary.html") {
        return Err("fixture");
    }
    if !matches!(mode.as_str(), "notify" | "await") {
        return Err("mode");
    }
    let endpoint = std::env::var("SLICC_CDP_URL").map_err(|_| "endpoint")?;
    if !endpoint.starts_with("ws://127.0.0.1:") {
        return Err("not-kernel-facade");
    }
    let ws = ws_connect(&endpoint).map_err(|_| "connect")?;
    let receipt = Rc::new(RefCell::new(Receipt::default()));
    let transport = Observed {
        ws,
        receipt: Rc::clone(&receipt),
    };
    let mut client = Cdp::from_transport_with(Box::new(transport), ReceiveBudget::default());
    navigate(&mut client, &receipt, &mode, &url)
}

fn main() {
    if let Err(stage) = run() {
        eprintln!("navigation-failed {stage}");
        std::process::exit(1);
    }
}
