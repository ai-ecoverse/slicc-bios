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
    boundary: Boundary,
}

#[derive(Default)]
struct Boundary {
    url: String,
    deadline: Option<Instant>,
    document_session: Option<String>,
    enable_id: Option<i64>,
    document_enabled: bool,
    pause: Option<(String, String)>,
    role: &'static str,
    answer: bool,
    continue_id: Option<i64>,
    continue_reply: Option<&'static str>,
    rejection: Option<&'static str>,
    later_role: Option<&'static str>,
    committed: bool,
    current_commit: bool,
    loaded: bool,
    helper_commit: bool,
    reply_error: bool,
}

fn rejection(error: &Value, session: &str) -> &'static str {
    if error["code"].as_i64() != Some(-32000) {
        return "unknown";
    }
    match error["message"].as_str() {
        Some("slicc: refused: this request wasn’t seen, so it could be seven’s or the vault’s") => "request-not-seen",
        Some("slicc: refused: seven’s own pages and the vault are out of reach of browser automation") => "out-of-reach",
        Some("slicc: refused: the CDP guard couldn’t check this answer, so it held it back") => "check-held-back",
        Some("slicc: refused: the guard couldn’t keep seven’s pages and the vault out of this tab, so it refuses commands there") => "unguarded-tab",
        Some("slicc: refused: the guard couldn’t keep seven’s pages and the vault out of this tab, so it refuses commands there: the page isn’t answering, and a dialog may be waiting in it") => "unanswered-page",
        Some("slicc: refused: this session has no record of that request. Use a request ID reported to this session.") => "session-no-record",
        Some("slicc: refused: this page or frame is protected and cannot be read or controlled.") => "surface-protected",
        Some("slicc: refused: navigation not settled, retry") => "navigation-unsettled",
        Some("slicc: refused: this tab's page isn't answering, so the guard couldn't check its frames; a dialog may be waiting in the tab") => "frames-unanswered",
        Some("slicc-extension: relay disconnected") => "relay-disconnected",
        Some("Target detached") => "target-detached",
        Some(message) if message.strip_prefix("No tab attached for sessionId: ").and_then(|s| s.strip_suffix(". Attach to a target first.")) == Some(session) => "session-detached",
        _ => "unknown",
    }
}

impl Boundary {
    fn sent(&mut self, m: &Value) {
        if m["method"] == "Fetch.enable" {
            if let Some(session) = m["sessionId"].as_str() {
                if m.pointer("/params/patterns/0/urlPattern") == Some(&json!("*"))
                    && m.pointer("/params/patterns/0/resourceType") == Some(&json!("Document"))
                    && m.pointer("/params/patterns/0/requestStage") == Some(&json!("Request"))
                {
                    self.document_session = Some(session.to_owned());
                    self.enable_id = m["id"].as_i64();
                    self.document_enabled = false;
                }
            }
        }
        if m["method"] == "Fetch.continueRequest"
            && self.deadline.is_some_and(|end| Instant::now() <= end)
        {
            if let Some((session, request)) = &self.pause {
                if m["sessionId"] == *session && m["params"]["requestId"] == *request {
                    if self.answer || self.role != "helper-document" || m["id"].as_i64().is_none() {
                        self.continue_reply = Some("unknown");
                    } else {
                        self.continue_id = m["id"].as_i64();
                    }
                    self.answer = true;
                }
            }
        }
    }

    fn received(&mut self, m: &Value, owner: &str) {
        if !self.deadline.is_some_and(|end| Instant::now() <= end) {
            return;
        }
        if self.continue_id.is_some()
            && self.continue_id == m["id"].as_i64()
            && self
                .pause
                .as_ref()
                .is_some_and(|(sid, _)| m["sessionId"] == *sid)
        {
            self.continue_reply = Some(
                match (self.continue_reply, m.get("error"), m.get("result")) {
                    (None, Some(error @ Value::Object(_)), None) => {
                        self.rejection =
                            Some(rejection(error, m["sessionId"].as_str().unwrap_or("")));
                        "error"
                    }
                    (None, None, Some(Value::Object(_))) => "success",
                    _ => "unknown",
                },
            );
        }
        if m["method"] == "Fetch.requestPaused"
            && m["params"]["resourceType"] == "Document"
            && m["params"]["request"]["url"] == self.url
            && m["params"].get("responseStatusCode").is_none()
            && m["params"].get("responseErrorReason").is_none()
        {
            if let (Some(session), Some(id)) =
                (m["sessionId"].as_str(), m["params"]["requestId"].as_str())
            {
                let role =
                    if self.document_enabled && Some(session) == self.document_session.as_deref() {
                        "helper-document"
                    } else if session == owner {
                        "fixture-owner"
                    } else {
                        "unknown"
                    };
                if self.pause.is_some() {
                    if self.continue_id.is_some() {
                        self.later_role = Some(if self.later_role.is_some() {
                            "multiple"
                        } else {
                            role
                        });
                    }
                    self.role = "multiple";
                } else {
                    self.role = role;
                    self.pause = Some((session.to_owned(), id.to_owned()));
                }
            }
        }
        if m["sessionId"] != owner {
            return;
        }
        if m["method"] == "Page.frameNavigated" && m.pointer("/params/frame/parentId").is_none() {
            self.current_commit = m["params"]["frame"]["url"] == self.url;
            self.committed |= self.current_commit;
        }
        self.loaded |= self.current_commit && m["method"] == "Page.loadEventFired";
    }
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
        if let Ok(m) = serde_json::from_str::<Value>(text) {
            r.boundary.sent(&m);
            if !r.session.is_empty()
                && m["method"] == "Page.navigate"
                && m["sessionId"] == r.session
            {
                r.duplicate |= r.request.is_some();
                r.request = m["id"].as_i64();
            }
        }
        Ok(())
    }

    fn recv_text(&mut self, deadline: Instant) -> Result<Option<String>, String> {
        let text = self.ws.recv_text(deadline)?;
        let mut r = self.receipt.borrow_mut();
        if let Some(text) = &text {
            if let Ok(m) = serde_json::from_str::<Value>(text) {
                let Receipt {
                    session,
                    boundary,
                    request,
                    ..
                } = &mut *r;
                if boundary.enable_id.is_some()
                    && m["id"].as_i64() == boundary.enable_id
                    && m["sessionId"].as_str() == boundary.document_session.as_deref()
                {
                    boundary.document_enabled =
                        m.get("error").is_none() && m.get("result").is_some();
                }
                if request.is_some() {
                    boundary.received(&m, session);
                }
                if request.is_some() && m["id"].as_i64() == *request && m["sessionId"] == r.session
                {
                    r.boundary.reply_error = m.get("error").is_some();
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
    receipt.borrow_mut().boundary.deadline = Some(deadline);
    println!("navigation-start");
    let start = owner.events().len();
    let args = json!({"url":url});
    let waited = owner.notify("Page.navigate", args, Some(&session));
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
                if committed && Instant::now() <= deadline {
                    receipt.borrow_mut().boundary.helper_commit = true;
                }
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
    let b = &r.boundary;
    let kind = match r.reply {
        _ if r.duplicate => "ambiguous",
        Some((_, at)) if at > deadline => "not-seen",
        Some((true, _)) => "success",
        Some(_) if b.reply_error => "error",
        Some(_) => "unsuccessful-result",
        None => "not-seen",
    };
    println!(
        "wire-phase reply={kind} documentEnabled={} commit={} load={} pause={} continueWrite={} helperCommit={}",
        b.document_enabled,
        b.committed,
        b.loaded,
        if b.role.is_empty() {
            "not-seen"
        } else {
            b.role
        },
        match (b.role,b.answer) { ("",_) | ("multiple",_) => "unknown", (_,true) => "sent", _ => "not-seen" },
        b.helper_commit
    );
    let continue_reply = b.continue_reply.unwrap_or(if b.continue_id.is_some() {
        "unseen"
    } else {
        "unknown"
    });
    let later_pause = b.later_role.unwrap_or(if b.continue_id.is_some() {
        "unseen"
    } else {
        "unknown"
    });
    println!("continue-phase reply={continue_reply} laterPause={later_pause}");
    if continue_reply == "error" {
        println!("continue-error class={}", b.rejection.unwrap_or("unknown"));
    }
    println!("navigation-result sent={sent} returned={returned} reply={reply} load={load}");
    if sent && returned && reply && load && !read_error {
        Ok(())
    } else {
        Err("navigation")
    }
}

fn run() -> Result<(), &'static str> {
    let url = std::env::args().nth(1).ok_or("fixture")?;
    if !url.starts_with("http://navigation.test:") || !url.ends_with("/ordinary.html") {
        return Err("fixture");
    }
    let endpoint = std::env::var("SLICC_CDP_URL").map_err(|_| "endpoint")?;
    if !endpoint.starts_with("ws://127.0.0.1:") {
        return Err("not-kernel-facade");
    }
    let ws = ws_connect(&endpoint).map_err(|_| "connect")?;
    let receipt = Rc::new(RefCell::new(Receipt {
        boundary: Boundary {
            url: url.clone(),
            ..Default::default()
        },
        ..Default::default()
    }));
    let transport = Observed {
        ws,
        receipt: Rc::clone(&receipt),
    };
    let mut client = Cdp::from_transport_with(Box::new(transport), ReceiveBudget::default());
    navigate(&mut client, &receipt, &url)
}

fn main() {
    if let Err(stage) = run() {
        eprintln!("navigation-failed {stage}");
        std::process::exit(1);
    }
}
