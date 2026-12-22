//! Sends the due-gauge emails through the company's SMTP server. The password lives where other
//! connection passwords do (the keyring, under the connection ID "smtp").

use lettre::message::{header::ContentType, Mailbox, MultiPart, SinglePart};
use lettre::transport::smtp::authentication::Credentials;
use lettre::{AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor};
use serde::{Deserialize, Serialize};

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SmtpSpec {
    pub host: String,
    pub port: u16,
    /// "starttls", "tls" (implicit, usually 465) or "none" (a relay inside the network).
    pub security: String,
    pub user: Option<String>,
    pub from: String,
}

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct OutMail {
    pub to: Vec<String>,
    pub cc: Vec<String>,
    pub subject: String,
    pub text: String,
    pub html: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SendResult {
    pub sent: usize,
    /// One line per message that failed: who it was for and why.
    pub failed: Vec<String>,
}

fn mailbox(s: &str) -> Result<Mailbox, String> {
    s.trim().parse::<Mailbox>().map_err(|_| format!("\"{}\" isn't an email address", s.trim()))
}

fn transport(spec: &SmtpSpec, password: Option<String>) -> Result<AsyncSmtpTransport<Tokio1Executor>, String> {
    let host = spec.host.trim();
    if host.is_empty() {
        return Err("No mail server is set.".into());
    }
    let mut b = match spec.security.as_str() {
        "tls" => AsyncSmtpTransport::<Tokio1Executor>::relay(host).map_err(|e| e.to_string())?,
        "none" => AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(host),
        _ => AsyncSmtpTransport::<Tokio1Executor>::starttls_relay(host).map_err(|e| e.to_string())?,
    }
    .port(spec.port)
    .timeout(Some(std::time::Duration::from_secs(20)));
    if let Some(user) = spec.user.as_deref().filter(|u| !u.trim().is_empty()) {
        b = b.credentials(Credentials::new(user.trim().to_string(), password.unwrap_or_default()));
    }
    Ok(b.build())
}

fn build(spec: &SmtpSpec, m: &OutMail) -> Result<Message, String> {
    let mut b = Message::builder().from(mailbox(&spec.from)?).subject(m.subject.clone());
    let mut any = false;
    for t in m.to.iter().filter(|t| !t.trim().is_empty()) {
        b = b.to(mailbox(t)?);
        any = true;
    }
    for c in m.cc.iter().filter(|t| !t.trim().is_empty()) {
        b = b.cc(mailbox(c)?);
        any = true;
    }
    if !any {
        return Err("no one to send it to".into());
    }
    let r = match &m.html {
        Some(html) => b.multipart(
            MultiPart::alternative()
                .singlepart(SinglePart::builder().header(ContentType::TEXT_PLAIN).body(m.text.clone()))
                .singlepart(SinglePart::builder().header(ContentType::TEXT_HTML).body(html.clone())),
        ),
        None => b.header(ContentType::TEXT_PLAIN).body(m.text.clone()),
    };
    r.map_err(|e| e.to_string())
}

/// Checks the server answers and accepts the sign-in.
pub async fn test(spec: &SmtpSpec, password: Option<String>) -> Result<(), String> {
    let t = transport(spec, password)?;
    match t.test_connection().await {
        Ok(true) => Ok(()),
        Ok(false) => Err("The mail server didn't answer.".into()),
        Err(e) => Err(format!("The mail server refused: {e}")),
    }
}

/// Sends each message on its own, so one bad address doesn't stop the rest.
pub async fn send(spec: &SmtpSpec, password: Option<String>, mails: &[OutMail]) -> Result<SendResult, String> {
    let t = transport(spec, password)?;
    let mut res = SendResult { sent: 0, failed: vec![] };
    for m in mails {
        let who = m.to.first().cloned().unwrap_or_default();
        match build(spec, m) {
            Ok(msg) => match t.send(msg).await {
                Ok(_) => res.sent += 1,
                Err(e) => res.failed.push(format!("{who}: {e}")),
            },
            Err(e) => res.failed.push(format!("{who}: {e}")),
        }
    }
    Ok(res)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_messages() {
        let spec = SmtpSpec { host: "mail.example.com".into(), port: 587, security: "starttls".into(), user: None, from: "Calibration <cal@example.com>".into() };
        let m = OutMail { to: vec!["qa@example.com".into()], cc: vec!["".into()], subject: "Due".into(), text: "hi".into(), html: Some("<p>hi</p>".into()) };
        let msg = build(&spec, &m).unwrap();
        let raw = String::from_utf8(msg.formatted()).unwrap();
        assert!(raw.contains("To: qa@example.com") && raw.contains("Subject: Due") && raw.contains("text/html"));
        assert!(build(&spec, &OutMail { to: vec![], cc: vec![], subject: "x".into(), text: "x".into(), html: None }).is_err());
        assert!(build(&spec, &OutMail { to: vec!["not an address".into()], cc: vec![], subject: "x".into(), text: "x".into(), html: None }).is_err());
        assert!(transport(&SmtpSpec { host: " ".into(), ..spec.clone() }, None).is_err());
    }

    /// Needs a plain SMTP server on CS_TEST_SMTP's port (e.g. `python -m aiosmtpd -n -l :2525`).
    #[test]
    fn sends_to_local_server() {
        let Ok(port) = std::env::var("CS_TEST_SMTP") else { return };
        let spec = SmtpSpec { host: "127.0.0.1".into(), port: port.parse().unwrap(), security: "none".into(), user: None, from: "cal@example.com".into() };
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        rt.block_on(async {
            test(&spec, None).await.unwrap();
            let ok = OutMail { to: vec!["qa@example.com".into()], cc: vec![], subject: "Due".into(), text: "hi".into(), html: None };
            let bad = OutMail { to: vec!["nope".into()], ..ok.clone() };
            let r = send(&spec, None, &[ok, bad]).await.unwrap();
            assert_eq!(r.sent, 1);
            assert_eq!(r.failed.len(), 1);
        });
    }
}
