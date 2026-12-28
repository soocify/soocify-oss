//! Pure async IMAP4rev1 mailbox sync over TLS (`tokio-rustls` + `webpki-roots`)
//! with plain TCP fallback, `LOGIN` and `AUTHENTICATE XOAUTH2` authentication,
//! RFC 2822 header parsing, and idempotent ingestion into `inbox_threads` +
//! `inbox_messages`.

use std::{
    collections::HashMap,
    io,
    pin::Pin,
    sync::Arc,
    task::{Context, Poll},
    time::Duration,
};

use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use chrono::{DateTime, Datelike, Duration as ChronoDuration, Utc};
use rustls::{pki_types::ServerName, ClientConfig, RootCertStore};
use sqlx::PgPool;
use tokio::{
    io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader, ReadBuf},
    net::TcpStream,
    time::timeout,
};
use tokio_rustls::TlsConnector;
use uuid::Uuid;

use crate::{
    crypto::decrypt_token,
    error::{AppError, AppResult},
};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const IO_TIMEOUT: Duration = Duration::from_secs(20);
const MAX_UIDS_PER_SYNC: usize = 50;
const MAX_LITERAL_BYTES: usize = 4 * 1024 * 1024;
const MAX_RESPONSE_BYTES: usize = 16 * 1024 * 1024;
const MAX_BODY_CHARS: usize = 50_000;
const INITIAL_LOOKBACK_DAYS: i64 = 14;
const INCREMENTAL_OVERLAP_DAYS: i64 = 2;
const MAX_LOOKBACK_DAYS: i64 = 30;

/// Parsed email message extracted from an IMAP `UID FETCH` response.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedEmailMessage {
    pub uid: u64,
    pub message_id: String,
    pub in_reply_to: Option<String>,
    pub from_email: String,
    pub from_name: Option<String>,
    pub subject: String,
    pub body_text: String,
    pub received_at: DateTime<Utc>,
}

#[derive(Debug, sqlx::FromRow)]
struct ImapAccountRow {
    id: Uuid,
    organization_id: Uuid,
    email_address: String,
    auth_type: String,
    imap_host: String,
    imap_port: i32,
    imap_secure: bool,
    imap_user: String,
    imap_password: Option<String>,
    oauth_access_token: Option<String>,
    is_active: bool,
    uid_validity: Option<String>,
    last_uid: i64,
    last_synced_at: Option<DateTime<Utc>>,
}

struct FetchSyncOutput {
    messages: Vec<ParsedEmailMessage>,
    uid_validity: Option<String>,
    max_uid: u64,
}

// ---------------------------------------------------------------------------
// Pure exported parsers & protocol helpers
// ---------------------------------------------------------------------------

/// Encodes a SASL `XOAUTH2` initial client response for IMAP/SMTP OAuth2 auth.
///
/// Format per RFC 7628 / Google / Microsoft XOAUTH2:
/// `base64("user=<email>\x01auth=Bearer <access_token>\x01\x01")`.
pub fn encode_xoauth2(email: &str, access_token: &str) -> String {
    let payload = format!("user={email}\x01auth=Bearer {access_token}\x01\x01");
    B64.encode(payload.as_bytes())
}

/// Parses RFC 2822 email headers into a lowercase-keyed map, unfolding
/// multi-line continuation headers (lines starting with space or tab).
pub fn parse_rfc2822_headers(raw: &str) -> HashMap<String, String> {
    let mut headers: HashMap<String, String> = HashMap::new();
    let mut current_key: Option<String> = None;

    for raw_line in raw.lines() {
        let line = raw_line.trim_end_matches('\r');
        if line.is_empty() {
            if current_key.is_some() {
                break;
            }
            continue;
        }

        if line.starts_with(' ') || line.starts_with('\t') {
            if let Some(ref key) = current_key {
                let continuation = line.trim();
                if !continuation.is_empty() {
                    if let Some(val) = headers.get_mut(key) {
                        if !val.is_empty() {
                            val.push(' ');
                        }
                        val.push_str(continuation);
                    }
                }
            }
            continue;
        }

        if let Some((name, value)) = line.split_once(':') {
            let key = name.trim().to_ascii_lowercase();
            if key.is_empty() {
                current_key = None;
                continue;
            }
            let val = value.trim().to_string();
            if key == "references" {
                headers
                    .entry(key.clone())
                    .and_modify(|existing| {
                        if !val.is_empty() {
                            if !existing.is_empty() {
                                existing.push(' ');
                            }
                            existing.push_str(&val);
                        }
                    })
                    .or_insert(val);
            } else {
                headers.insert(key.clone(), val);
            }
            current_key = Some(key);
        } else {
            current_key = None;
        }
    }

    headers
}

/// Extracts `(lowercase_email, optional_display_name)` from an RFC 2822 `From` header.
pub fn extract_sender(from_header: &str) -> (String, Option<String>) {
    let entry = first_address_entry(from_header).trim();
    if entry.is_empty() {
        return (String::new(), None);
    }

    if let (Some(lt), Some(gt)) = (entry.find('<'), entry.rfind('>')) {
        if lt < gt {
            let email = entry[lt + 1..gt].trim().to_ascii_lowercase();
            let raw_name = entry[..lt].trim();
            let cleaned_name = unquote_display_name(raw_name);
            let name = if cleaned_name.is_empty() {
                None
            } else {
                Some(cleaned_name)
            };
            return (email, name);
        }
    }

    if let (Some(lp), Some(rp)) = (entry.find('('), entry.rfind(')')) {
        if lp < rp {
            let email = entry[..lp].trim().to_ascii_lowercase();
            let comment = entry[lp + 1..rp].trim();
            let name = if comment.is_empty() {
                None
            } else {
                Some(comment.to_string())
            };
            return (email, name);
        }
    }

    let email = entry
        .trim_matches(|c| c == '<' || c == '>' || c == '"')
        .trim()
        .to_ascii_lowercase();
    (email, None)
}

/// Normalizes an email subject into a stable thread grouping key by stripping
/// leading `Re:`, `Fwd:`, and `Fw:` prefixes (including repeats and counts like
/// `Re[2]:`), collapsing whitespace, and lowercasing.
pub fn normalize_subject_thread_key(subject: &str) -> String {
    let mut current = subject.trim();
    loop {
        let trimmed = current.trim_start();
        if let Some(rest) = strip_subject_prefix(trimmed) {
            current = rest;
        } else {
            current = trimmed;
            break;
        }
    }

    current
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_ascii_lowercase()
}

/// Parses UIDs returned by an IMAP `UID SEARCH` response (`* SEARCH 101 102 ...`).
pub fn parse_uid_search_response(resp: &str) -> Vec<u64> {
    let mut uids = Vec::new();
    for raw_line in resp.lines() {
        let line = raw_line.trim();
        if line.len() >= 8 && line.is_char_boundary(8) && line[..8].eq_ignore_ascii_case("* SEARCH")
        {
            let rest = &line[8..];
            if rest.is_empty() || rest.starts_with(' ') || rest.starts_with('\t') {
                for token in rest.split_whitespace() {
                    if let Ok(uid) = token.parse::<u64>() {
                        if uid > 0 {
                            uids.push(uid);
                        }
                    }
                }
            }
        }
    }
    uids.sort_unstable();
    uids.dedup();
    uids
}

fn first_address_entry(raw: &str) -> &str {
    let bytes = raw.as_bytes();
    let mut in_quotes = false;
    let mut escaped = false;
    for (idx, &b) in bytes.iter().enumerate() {
        if escaped {
            escaped = false;
            continue;
        }
        match b {
            b'\\' if in_quotes => escaped = true,
            b'"' => in_quotes = !in_quotes,
            b',' if !in_quotes => return &raw[..idx],
            _ => {}
        }
    }
    raw
}

fn unquote_display_name(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.len() >= 2 && trimmed.starts_with('"') && trimmed.ends_with('"') {
        let inner = &trimmed[1..trimmed.len() - 1];
        let mut out = String::with_capacity(inner.len());
        let mut chars = inner.chars();
        while let Some(ch) = chars.next() {
            if ch == '\\' {
                if let Some(next) = chars.next() {
                    out.push(next);
                }
            } else {
                out.push(ch);
            }
        }
        out.trim().to_string()
    } else {
        trimmed.to_string()
    }
}

fn strip_subject_prefix(s: &str) -> Option<&str> {
    for prefix in ["fwd", "re", "fw"] {
        let plen = prefix.len();
        if s.len() > plen && s.is_char_boundary(plen) && s[..plen].eq_ignore_ascii_case(prefix) {
            let after_prefix = &s[plen..];
            if let Some(rest) = after_prefix.strip_prefix(':') {
                return Some(rest);
            }
            if let Some(bracketed) = after_prefix.strip_prefix('[') {
                if let Some((digits, after_bracket)) = bracketed.split_once(']') {
                    if !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()) {
                        if let Some(rest) = after_bracket.strip_prefix(':') {
                            return Some(rest);
                        }
                    }
                }
            }
        }
    }
    None
}

// ---------------------------------------------------------------------------
// Async IMAP4rev1 Client (TLS via tokio-rustls + webpki-roots, or plain TCP)
// ---------------------------------------------------------------------------

enum ImapStream {
    Tls(Box<tokio_rustls::client::TlsStream<TcpStream>>),
    Plain(TcpStream),
}

impl AsyncRead for ImapStream {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        match self.get_mut() {
            Self::Tls(stream) => Pin::new(stream).poll_read(cx, buf),
            Self::Plain(stream) => Pin::new(stream).poll_read(cx, buf),
        }
    }
}

impl AsyncWrite for ImapStream {
    fn poll_write(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        match self.get_mut() {
            Self::Tls(stream) => Pin::new(stream).poll_write(cx, buf),
            Self::Plain(stream) => Pin::new(stream).poll_write(cx, buf),
        }
    }

    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        match self.get_mut() {
            Self::Tls(stream) => Pin::new(stream).poll_flush(cx),
            Self::Plain(stream) => Pin::new(stream).poll_flush(cx),
        }
    }

    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        match self.get_mut() {
            Self::Tls(stream) => Pin::new(stream).poll_shutdown(cx),
            Self::Plain(stream) => Pin::new(stream).poll_shutdown(cx),
        }
    }
}

struct ImapClient {
    reader: BufReader<ImapStream>,
    tag_seq: u32,
}

impl ImapClient {
    async fn connect(host: &str, port: u16, secure: bool) -> AppResult<Self> {
        let host_trimmed = host.trim();
        if host_trimmed.is_empty() {
            return Err(AppError::bad_request("IMAP host is not configured"));
        }

        let addr = format!("{host_trimmed}:{port}");
        let tcp = timeout(CONNECT_TIMEOUT, TcpStream::connect(&addr))
            .await
            .map_err(|_| {
                AppError::Internal(anyhow::anyhow!("IMAP TCP connection to {addr} timed out"))
            })?
            .map_err(|err| {
                AppError::Internal(anyhow::anyhow!(
                    "IMAP TCP connection to {addr} failed: {err}"
                ))
            })?;

        let stream = if secure {
            let mut root_store = RootCertStore::empty();
            root_store.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());

            #[allow(deprecated)]
            let provider = Arc::new(rustls::crypto::ring::default_provider());
            let tls_config = ClientConfig::builder_with_provider(provider)
                .with_safe_default_protocol_versions()
                .map_err(|err| {
                    AppError::Internal(anyhow::anyhow!("Failed to configure TLS versions: {err}"))
                })?
                .with_root_certificates(root_store)
                .with_no_client_auth();

            let connector = TlsConnector::from(Arc::new(tls_config));
            let server_name = ServerName::try_from(host_trimmed.to_string()).map_err(|err| {
                AppError::bad_request(format!(
                    "Invalid IMAP server hostname '{host_trimmed}': {err}"
                ))
            })?;

            let tls = timeout(CONNECT_TIMEOUT, connector.connect(server_name, tcp))
                .await
                .map_err(|_| {
                    AppError::Internal(anyhow::anyhow!(
                        "IMAP TLS handshake with {host_trimmed} timed out"
                    ))
                })?
                .map_err(|err| {
                    AppError::Internal(anyhow::anyhow!(
                        "IMAP TLS handshake with {host_trimmed} failed: {err}"
                    ))
                })?;

            ImapStream::Tls(Box::new(tls))
        } else {
            ImapStream::Plain(tcp)
        };

        let mut client = Self {
            reader: BufReader::new(stream),
            tag_seq: 0,
        };

        // Read initial untagged server greeting (`* OK ...`).
        let mut greeting = Vec::new();
        let n = timeout(
            CONNECT_TIMEOUT,
            client.reader.read_until(b'\n', &mut greeting),
        )
        .await
        .map_err(|_| AppError::Internal(anyhow::anyhow!("IMAP greeting timed out")))?
        .map_err(|err| AppError::Internal(anyhow::anyhow!("IMAP greeting read failed: {err}")))?;

        if n == 0 {
            return Err(AppError::Internal(anyhow::anyhow!(
                "IMAP server closed connection before greeting"
            )));
        }

        let greeting_str = String::from_utf8_lossy(&greeting);
        if !greeting_str.trim_start().starts_with("* OK")
            && !greeting_str.trim_start().starts_with("* PREAUTH")
        {
            return Err(AppError::Internal(anyhow::anyhow!(
                "Unexpected IMAP server greeting: {}",
                greeting_str.trim()
            )));
        }

        Ok(client)
    }

    fn next_tag(&mut self) -> String {
        self.tag_seq = self.tag_seq.wrapping_add(1);
        format!("A{:04}", self.tag_seq)
    }

    async fn send_command(
        &mut self,
        command: &str,
        allow_continuation: bool,
    ) -> AppResult<Vec<u8>> {
        let tag = self.next_tag();
        let wire = format!("{tag} {command}\r\n");

        timeout(IO_TIMEOUT, self.reader.get_mut().write_all(wire.as_bytes()))
            .await
            .map_err(|_| AppError::Internal(anyhow::anyhow!("IMAP write timed out")))?
            .map_err(|err| AppError::Internal(anyhow::anyhow!("IMAP write failed: {err}")))?;
        timeout(IO_TIMEOUT, self.reader.get_mut().flush())
            .await
            .map_err(|_| AppError::Internal(anyhow::anyhow!("IMAP flush timed out")))?
            .map_err(|err| AppError::Internal(anyhow::anyhow!("IMAP flush failed: {err}")))?;

        self.read_tagged_response(&tag, allow_continuation).await
    }

    async fn read_tagged_response(
        &mut self,
        tag: &str,
        allow_continuation: bool,
    ) -> AppResult<Vec<u8>> {
        let tag_prefix = format!("{tag} ");
        let mut response = Vec::new();

        loop {
            let mut line = Vec::new();
            let n = timeout(IO_TIMEOUT, self.reader.read_until(b'\n', &mut line))
                .await
                .map_err(|_| AppError::Internal(anyhow::anyhow!("IMAP read timed out")))?
                .map_err(|err| AppError::Internal(anyhow::anyhow!("IMAP read failed: {err}")))?;

            if n == 0 {
                return Err(AppError::Internal(anyhow::anyhow!(
                    "IMAP server closed connection unexpectedly"
                )));
            }

            if response.len().saturating_add(line.len()) > MAX_RESPONSE_BYTES {
                return Err(AppError::Internal(anyhow::anyhow!(
                    "IMAP response exceeded maximum allowed size"
                )));
            }

            if allow_continuation && line.starts_with(b"+") {
                timeout(IO_TIMEOUT, self.reader.get_mut().write_all(b"\r\n"))
                    .await
                    .map_err(|_| {
                        AppError::Internal(anyhow::anyhow!("IMAP continuation write timed out"))
                    })?
                    .map_err(|err| {
                        AppError::Internal(anyhow::anyhow!("IMAP continuation write failed: {err}"))
                    })?;
                timeout(IO_TIMEOUT, self.reader.get_mut().flush())
                    .await
                    .map_err(|_| {
                        AppError::Internal(anyhow::anyhow!("IMAP continuation flush timed out"))
                    })?
                    .map_err(|err| {
                        AppError::Internal(anyhow::anyhow!("IMAP continuation flush failed: {err}"))
                    })?;
                response.extend_from_slice(&line);
                continue;
            }

            let literal_len = parse_trailing_literal_len(&line);
            response.extend_from_slice(&line);

            if let Some(lit_len) = literal_len {
                if lit_len > MAX_LITERAL_BYTES {
                    return Err(AppError::Internal(anyhow::anyhow!(
                        "IMAP literal of {lit_len} bytes exceeds limit"
                    )));
                }
                if response.len().saturating_add(lit_len) > MAX_RESPONSE_BYTES {
                    return Err(AppError::Internal(anyhow::anyhow!(
                        "IMAP response with literal exceeded maximum allowed size"
                    )));
                }
                let mut lit_buf = vec![0u8; lit_len];
                timeout(IO_TIMEOUT, self.reader.read_exact(&mut lit_buf))
                    .await
                    .map_err(|_| {
                        AppError::Internal(anyhow::anyhow!("IMAP literal read timed out"))
                    })?
                    .map_err(|err| {
                        AppError::Internal(anyhow::anyhow!("IMAP literal read failed: {err}"))
                    })?;
                response.extend_from_slice(&lit_buf);
                continue;
            }

            if let Some(rest) = line.strip_prefix(tag_prefix.as_bytes()) {
                let status_line = String::from_utf8_lossy(rest).trim().to_string();
                let is_ok = status_line.len() >= 2
                    && status_line.is_char_boundary(2)
                    && status_line[..2].eq_ignore_ascii_case("OK")
                    && (status_line.len() == 2 || status_line.as_bytes()[2].is_ascii_whitespace());
                if is_ok {
                    return Ok(response);
                }
                return Err(AppError::Internal(anyhow::anyhow!(
                    "IMAP command rejected: {status_line}"
                )));
            }
        }
    }

    async fn login(&mut self, username: &str, password: &str) -> AppResult<()> {
        let cmd = format!(
            "LOGIN {} {}",
            quote_imap_string(username),
            quote_imap_string(password)
        );
        self.send_command(&cmd, false).await?;
        Ok(())
    }

    async fn authenticate_xoauth2(&mut self, email: &str, access_token: &str) -> AppResult<()> {
        let encoded = encode_xoauth2(email, access_token);
        let cmd = format!("AUTHENTICATE XOAUTH2 {encoded}");
        self.send_command(&cmd, true).await?;
        Ok(())
    }

    async fn select_inbox(&mut self) -> AppResult<Option<String>> {
        let resp = self.send_command("SELECT INBOX", false).await?;
        let text = String::from_utf8_lossy(&resp);
        Ok(parse_uid_validity(&text))
    }

    async fn uid_search_since(&mut self, since: DateTime<Utc>) -> AppResult<Vec<u64>> {
        let imap_date = format_imap_date(since);
        let cmd = format!("UID SEARCH SINCE {imap_date}");
        let resp = self.send_command(&cmd, false).await?;
        let text = String::from_utf8_lossy(&resp);
        Ok(parse_uid_search_response(&text))
    }

    async fn uid_fetch_messages(&mut self, uids: &[u64]) -> AppResult<Vec<ParsedEmailMessage>> {
        if uids.is_empty() {
            return Ok(Vec::new());
        }
        let uid_set = uids
            .iter()
            .map(u64::to_string)
            .collect::<Vec<_>>()
            .join(",");
        let cmd = format!(
            "UID FETCH {uid_set} (UID INTERNALDATE BODY.PEEK[HEADER.FIELDS (FROM TO SUBJECT DATE MESSAGE-ID IN-REPLY-TO REFERENCES)] BODY.PEEK[TEXT])"
        );
        let resp = self.send_command(&cmd, false).await?;
        Ok(parse_imap_fetch_response(&resp))
    }

    async fn logout(mut self) {
        let _ = self.send_command("LOGOUT", false).await;
    }
}

fn quote_imap_string(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len() + 2);
    out.push('"');
    for ch in raw.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\r' | '\n' => {}
            _ => out.push(ch),
        }
    }
    out.push('"');
    out
}

fn format_imap_date(dt: DateTime<Utc>) -> String {
    let month = match dt.month() {
        1 => "Jan",
        2 => "Feb",
        3 => "Mar",
        4 => "Apr",
        5 => "May",
        6 => "Jun",
        7 => "Jul",
        8 => "Aug",
        9 => "Sep",
        10 => "Oct",
        11 => "Nov",
        _ => "Dec",
    };
    format!("{:02}-{month}-{}", dt.day(), dt.year())
}

fn parse_trailing_literal_len(line: &[u8]) -> Option<usize> {
    let without_lf = line.strip_suffix(b"\n").unwrap_or(line);
    let trimmed = without_lf.strip_suffix(b"\r").unwrap_or(without_lf);

    let without_brace = trimmed.strip_suffix(b"}")?;
    let without_plus = without_brace.strip_suffix(b"+").unwrap_or(without_brace);
    let open_idx = without_plus.iter().rposition(|&b| b == b'{')?;
    let digits = &without_plus[open_idx + 1..];
    if digits.is_empty() || !digits.iter().all(u8::is_ascii_digit) {
        return None;
    }
    std::str::from_utf8(digits).ok()?.parse::<usize>().ok()
}

fn parse_uid_validity(resp: &str) -> Option<String> {
    let upper = resp.to_ascii_uppercase();
    let idx = upper.find("[UIDVALIDITY ")?;
    let after = &resp[idx + "[UIDVALIDITY ".len()..];
    let end = after.find(']')?;
    let val = after[..end].trim();
    if !val.is_empty() && val.bytes().all(|b| b.is_ascii_digit()) {
        Some(val.to_string())
    } else {
        None
    }
}

// ---------------------------------------------------------------------------
// IMAP FETCH response parser
// ---------------------------------------------------------------------------

struct FetchCursor<'a> {
    buf: &'a [u8],
    pos: usize,
}

impl<'a> FetchCursor<'a> {
    fn new(buf: &'a [u8]) -> Self {
        Self { buf, pos: 0 }
    }

    fn is_eof(&self) -> bool {
        self.pos >= self.buf.len()
    }

    fn peek(&self) -> Option<u8> {
        self.buf.get(self.pos).copied()
    }

    fn skip_ws(&mut self) {
        while let Some(b) = self.peek() {
            if matches!(b, b' ' | b'\t' | b'\r' | b'\n') {
                self.pos += 1;
            } else {
                break;
            }
        }
    }

    fn skip_hws(&mut self) {
        while let Some(b) = self.peek() {
            if b == b' ' || b == b'\t' {
                self.pos += 1;
            } else {
                break;
            }
        }
    }

    fn skip_line(&mut self) {
        while let Some(b) = self.peek() {
            self.pos += 1;
            if b == b'\n' {
                break;
            }
        }
    }

    fn read_atom(&mut self) -> &'a [u8] {
        let start = self.pos;
        while let Some(b) = self.peek() {
            if matches!(
                b,
                b' ' | b'\t' | b'\r' | b'\n' | b'(' | b')' | b'[' | b']' | b'{' | b'"'
            ) {
                break;
            }
            self.pos += 1;
        }
        &self.buf[start..self.pos]
    }

    fn read_bracket_section(&mut self) -> Option<String> {
        if self.peek() != Some(b'[') {
            return None;
        }
        self.pos += 1;
        let start = self.pos;
        let mut paren_depth: usize = 0;
        while let Some(b) = self.peek() {
            match b {
                b'(' => paren_depth += 1,
                b')' => paren_depth = paren_depth.saturating_sub(1),
                b']' if paren_depth == 0 => {
                    let section = String::from_utf8_lossy(&self.buf[start..self.pos]).to_string();
                    self.pos += 1;
                    return Some(section);
                }
                _ => {}
            }
            self.pos += 1;
        }
        None
    }

    fn skip_angle_origin(&mut self) {
        if self.peek() == Some(b'<') {
            while let Some(b) = self.peek() {
                self.pos += 1;
                if b == b'>' {
                    break;
                }
            }
        }
    }

    fn read_imap_value(&mut self) -> Option<Vec<u8>> {
        self.skip_ws();
        match self.peek()? {
            b'{' => {
                self.pos += 1;
                let digit_start = self.pos;
                while let Some(b) = self.peek() {
                    if b.is_ascii_digit() {
                        self.pos += 1;
                    } else {
                        break;
                    }
                }
                let len_str = std::str::from_utf8(&self.buf[digit_start..self.pos]).ok()?;
                let lit_len = len_str.parse::<usize>().ok()?;
                if self.peek() == Some(b'+') {
                    self.pos += 1;
                }
                if self.peek() == Some(b'}') {
                    self.pos += 1;
                }
                if self.peek() == Some(b'\r') {
                    self.pos += 1;
                }
                if self.peek() == Some(b'\n') {
                    self.pos += 1;
                }
                let avail = self.buf.len().saturating_sub(self.pos);
                let take = lit_len.min(avail);
                let data = self.buf[self.pos..self.pos + take].to_vec();
                self.pos += take;
                Some(data)
            }
            b'"' => {
                self.pos += 1;
                let mut out = Vec::new();
                while let Some(b) = self.peek() {
                    self.pos += 1;
                    if b == b'\\' {
                        if let Some(escaped) = self.peek() {
                            self.pos += 1;
                            out.push(escaped);
                        }
                    } else if b == b'"' {
                        break;
                    } else {
                        out.push(b);
                    }
                }
                Some(out)
            }
            _ => {
                let atom = self.read_atom();
                if atom.eq_ignore_ascii_case(b"NIL") {
                    None
                } else {
                    Some(atom.to_vec())
                }
            }
        }
    }

    fn skip_paren_group(&mut self) {
        if self.peek() != Some(b'(') {
            return;
        }
        self.pos += 1;
        let mut depth: usize = 1;
        while !self.is_eof() && depth > 0 {
            self.skip_ws();
            match self.peek() {
                Some(b'(') => {
                    self.pos += 1;
                    depth += 1;
                }
                Some(b')') => {
                    self.pos += 1;
                    depth -= 1;
                }
                Some(b'"') | Some(b'{') => {
                    let _ = self.read_imap_value();
                }
                Some(_) => {
                    let atom = self.read_atom();
                    if atom.is_empty() {
                        self.pos += 1;
                    }
                }
                None => break,
            }
        }
    }
}

fn parse_imap_fetch_response(raw: &[u8]) -> Vec<ParsedEmailMessage> {
    let mut cursor = FetchCursor::new(raw);
    let mut messages = Vec::new();

    while !cursor.is_eof() {
        cursor.skip_ws();
        if cursor.peek() != Some(b'*') {
            cursor.skip_line();
            continue;
        }
        cursor.pos += 1;
        cursor.skip_hws();

        let seq_atom = cursor.read_atom();
        if seq_atom.is_empty() || !seq_atom.iter().all(u8::is_ascii_digit) {
            cursor.skip_line();
            continue;
        }

        cursor.skip_hws();
        let cmd_atom = cursor.read_atom();
        if !cmd_atom.eq_ignore_ascii_case(b"FETCH") {
            cursor.skip_line();
            continue;
        }

        cursor.skip_ws();
        if cursor.peek() != Some(b'(') {
            cursor.skip_line();
            continue;
        }
        cursor.pos += 1;

        let mut uid: Option<u64> = None;
        let mut internal_date: Option<String> = None;
        let mut raw_headers = String::new();
        let mut raw_body = String::new();

        while !cursor.is_eof() {
            cursor.skip_ws();
            if cursor.peek() == Some(b')') {
                cursor.pos += 1;
                break;
            }

            let key = cursor.read_atom();
            if key.is_empty() {
                cursor.pos += 1;
                continue;
            }

            if key.eq_ignore_ascii_case(b"UID") {
                cursor.skip_ws();
                let val = cursor.read_atom();
                if let Ok(s) = std::str::from_utf8(val) {
                    uid = s.parse::<u64>().ok();
                }
            } else if key.eq_ignore_ascii_case(b"INTERNALDATE") {
                if let Some(bytes) = cursor.read_imap_value() {
                    internal_date = Some(String::from_utf8_lossy(&bytes).to_string());
                }
            } else if key.eq_ignore_ascii_case(b"BODY") || key.eq_ignore_ascii_case(b"BODY.PEEK") {
                let section = cursor.read_bracket_section().unwrap_or_default();
                cursor.skip_angle_origin();
                let value = cursor.read_imap_value();
                if let Some(bytes) = value {
                    let section_upper = section.trim().to_ascii_uppercase();
                    if section_upper.starts_with("HEADER") {
                        raw_headers = String::from_utf8_lossy(&bytes).to_string();
                    } else if section_upper.starts_with("TEXT") {
                        raw_body = String::from_utf8_lossy(&bytes).to_string();
                    }
                }
            } else {
                cursor.skip_ws();
                if cursor.peek() == Some(b'(') {
                    cursor.skip_paren_group();
                } else {
                    let _ = cursor.read_imap_value();
                }
            }
        }

        let Some(parsed_uid) = uid.filter(|&u| u > 0) else {
            continue;
        };

        let headers = parse_rfc2822_headers(&raw_headers);
        let (from_email, from_name) =
            extract_sender(headers.get("from").map(String::as_str).unwrap_or(""));
        let subject = headers.get("subject").cloned().unwrap_or_default();
        let message_id = headers
            .get("message-id")
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| format!("<imap-uid-{parsed_uid}@local>"));
        let in_reply_to = headers
            .get("in-reply-to")
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .or_else(|| last_reference_message_id(headers.get("references").map(String::as_str)));
        let received_at = parse_email_timestamp(
            internal_date.as_deref(),
            headers.get("date").map(String::as_str),
        );
        let body_text = clean_body_text(&raw_body);

        messages.push(ParsedEmailMessage {
            uid: parsed_uid,
            message_id,
            in_reply_to,
            from_email,
            from_name,
            subject,
            body_text,
            received_at,
        });
    }

    messages
}

fn last_reference_message_id(references: Option<&str>) -> Option<String> {
    references?
        .split_whitespace()
        .rev()
        .find(|token| !token.is_empty())
        .map(ToString::to_string)
}

fn parse_email_timestamp(internal_date: Option<&str>, date_header: Option<&str>) -> DateTime<Utc> {
    if let Some(raw) = internal_date {
        let trimmed = raw.trim();
        if let Ok(dt) = DateTime::parse_from_str(trimmed, "%d-%b-%Y %H:%M:%S %z") {
            return dt.with_timezone(&Utc);
        }
    }
    if let Some(raw) = date_header {
        if let Ok(dt) = DateTime::parse_from_rfc2822(raw.trim()) {
            return dt.with_timezone(&Utc);
        }
    }
    Utc::now()
}

fn clean_body_text(raw: &str) -> String {
    let normalized = raw.replace("\r\n", "\n");
    normalized.trim().chars().take(MAX_BODY_CHARS).collect()
}

// ---------------------------------------------------------------------------
// Database sync & idempotent ingestion
// ---------------------------------------------------------------------------

/// Connects to the configured IMAP mailbox for `account_id`, fetches recent
/// messages, ingests new messages idempotently into `inbox_threads` and
/// `inbox_messages`, and updates `last_synced_at` / `last_error`.
pub async fn sync_email_account_imap(db: &PgPool, account_id: Uuid) -> AppResult<usize> {
    let account: ImapAccountRow = sqlx::query_as(
        r#"
        SELECT
            id, organization_id, email_address, auth_type,
            imap_host, imap_port, imap_secure, imap_user, imap_password,
            oauth_access_token, is_active, uid_validity, last_uid, last_synced_at
        FROM inbox_email_accounts
        WHERE id = $1
        LIMIT 1
        "#,
    )
    .bind(account_id)
    .fetch_optional(db)
    .await?
    .ok_or_else(|| AppError::not_found("Email account not found"))?;

    if !account.is_active {
        return Ok(0);
    }

    sqlx::query("UPDATE inbox_email_accounts SET sync_started_at = NOW() WHERE id = $1")
        .bind(account.id)
        .execute(db)
        .await?;

    match fetch_account_messages(&account).await {
        Ok(output) => {
            let mut ingested = 0usize;
            for msg in &output.messages {
                if ingest_message_idempotent(db, &account, msg).await? {
                    ingested += 1;
                }
            }

            let next_last_uid = i64::try_from(output.max_uid)
                .unwrap_or(account.last_uid)
                .max(account.last_uid);

            sqlx::query(
                r#"
                UPDATE inbox_email_accounts
                   SET last_synced_at = NOW(),
                       last_error = NULL,
                       last_uid = $2,
                       uid_validity = COALESCE($3, uid_validity),
                       updated_at = NOW()
                 WHERE id = $1
                "#,
            )
            .bind(account.id)
            .bind(next_last_uid)
            .bind(output.uid_validity.as_deref())
            .execute(db)
            .await?;

            Ok(ingested)
        }
        Err(err) => {
            let err_text: String = err.to_string().chars().take(500).collect();
            let _ = sqlx::query(
                r#"
                UPDATE inbox_email_accounts
                   SET last_error = $2,
                       updated_at = NOW()
                 WHERE id = $1
                "#,
            )
            .bind(account.id)
            .bind(&err_text)
            .execute(db)
            .await;

            Err(err)
        }
    }
}

/// Syncs every active email account with an IMAP host configured.
/// Individual mailbox errors are recorded on that account and logged so one
/// failing mailbox does not block other accounts.
pub async fn sync_all_active_email_accounts(db: &PgPool) -> AppResult<usize> {
    let account_ids: Vec<Uuid> = sqlx::query_scalar(
        r#"
        SELECT id
        FROM inbox_email_accounts
        WHERE is_active = true
          AND imap_host <> ''
        ORDER BY last_synced_at ASC NULLS FIRST
        "#,
    )
    .fetch_all(db)
    .await?;

    let mut total_ingested = 0usize;
    for account_id in account_ids {
        match sync_email_account_imap(db, account_id).await {
            Ok(count) => {
                total_ingested += count;
            }
            Err(err) => {
                tracing::warn!(
                    account_id = %account_id,
                    error = %err,
                    "IMAP sync failed for email account"
                );
            }
        }
    }

    Ok(total_ingested)
}

async fn fetch_account_messages(account: &ImapAccountRow) -> AppResult<FetchSyncOutput> {
    let port = u16::try_from(account.imap_port)
        .map_err(|_| AppError::bad_request(format!("Invalid IMAP port: {}", account.imap_port)))?;
    if port == 0 {
        return Err(AppError::bad_request("IMAP port must be greater than 0"));
    }

    let imap_user = if account.imap_user.trim().is_empty() {
        account.email_address.trim()
    } else {
        account.imap_user.trim()
    };

    let mut client = ImapClient::connect(&account.imap_host, port, account.imap_secure).await?;

    if account.auth_type.starts_with("oauth_") {
        let encrypted_token = account
            .oauth_access_token
            .as_deref()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                AppError::bad_request(
                    "OAuth access token is missing; reconnect this email account.",
                )
            })?;
        let access_token = decrypt_token(encrypted_token);
        if access_token.is_empty() {
            return Err(AppError::bad_request(
                "OAuth access token is empty; reconnect this email account.",
            ));
        }
        client
            .authenticate_xoauth2(imap_user, &access_token)
            .await?;
    } else {
        let encrypted_pass = account
            .imap_password
            .as_deref()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| AppError::bad_request("IMAP password is not configured"))?;
        let password = decrypt_token(encrypted_pass);
        if password.is_empty() {
            return Err(AppError::bad_request("IMAP password is empty"));
        }
        client.login(imap_user, &password).await?;
    }

    let uid_validity = client.select_inbox().await?;

    let now = Utc::now();
    let since = match account.last_synced_at {
        Some(prev) => {
            let candidate = prev - ChronoDuration::days(INCREMENTAL_OVERLAP_DAYS);
            let floor = now - ChronoDuration::days(MAX_LOOKBACK_DAYS);
            candidate.max(floor)
        }
        None => now - ChronoDuration::days(INITIAL_LOOKBACK_DAYS),
    };

    let mut uids = client.uid_search_since(since).await?;

    let same_uid_validity = match (account.uid_validity.as_deref(), uid_validity.as_deref()) {
        (Some(stored), Some(current)) => stored == current,
        _ => false,
    };
    if same_uid_validity && account.last_uid > 0 {
        let floor_uid = u64::try_from(account.last_uid).unwrap_or(0);
        uids.retain(|&u| u > floor_uid);
    }

    if uids.len() > MAX_UIDS_PER_SYNC {
        let start = uids.len() - MAX_UIDS_PER_SYNC;
        uids = uids.split_off(start);
    }

    let max_uid = uids.iter().copied().max().unwrap_or(0);
    let messages = if uids.is_empty() {
        Vec::new()
    } else {
        client.uid_fetch_messages(&uids).await?
    };

    client.logout().await;

    Ok(FetchSyncOutput {
        messages,
        uid_validity,
        max_uid,
    })
}

async fn ingest_message_idempotent(
    db: &PgPool,
    account: &ImapAccountRow,
    msg: &ParsedEmailMessage,
) -> AppResult<bool> {
    let msg_external_id = truncate_chars(&msg.message_id, 255);
    let parent_external_id = msg.in_reply_to.as_deref().map(|s| truncate_chars(s, 255));
    let sender_email = if msg.from_email.is_empty() {
        "unknown@unknown".to_string()
    } else {
        truncate_chars(&msg.from_email, 255)
    };
    let sender_name = msg
        .from_name
        .as_deref()
        .filter(|s| !s.is_empty())
        .map(|s| truncate_chars(s, 255))
        .unwrap_or_else(|| sender_email.clone());
    let subject_key = normalize_subject_thread_key(&msg.subject);
    let preview = truncate_chars(
        if msg.body_text.is_empty() {
            &msg.subject
        } else {
            &msg.body_text
        },
        200,
    );

    let is_outbound = sender_email.eq_ignore_ascii_case(&account.email_address);
    let direction = if is_outbound { "outbound" } else { "inbound" };
    let msg_status = if is_outbound { "sent" } else { "received" };

    let mut tx = db.begin().await?;

    // 1. Try matching an existing thread by In-Reply-To message ID.
    let mut existing_thread_id: Option<Uuid> = if let Some(ref reply_to) = parent_external_id {
        sqlx::query_scalar(
            r#"
            SELECT t.id
            FROM inbox_threads t
            WHERE t.email_account_id = $1
              AND (
                  t.external_id = $2
                  OR EXISTS (
                      SELECT 1
                      FROM inbox_messages m
                      WHERE m.thread_id = t.id AND m.external_id = $2
                  )
              )
            LIMIT 1
            "#,
        )
        .bind(account.id)
        .bind(reply_to)
        .fetch_optional(&mut *tx)
        .await?
    } else {
        None
    };

    // 2. Fallback: match by normalized subject + participant email on this mailbox.
    if existing_thread_id.is_none() && !subject_key.is_empty() && !is_outbound {
        existing_thread_id = sqlx::query_scalar(
            r#"
            SELECT id
            FROM inbox_threads
            WHERE email_account_id = $1
              AND LOWER(COALESCE(participant_external_id, '')) = LOWER($2)
              AND metadata->>'subjectKey' = $3
            ORDER BY last_message_at DESC NULLS LAST
            LIMIT 1
            "#,
        )
        .bind(account.id)
        .bind(&sender_email)
        .bind(&subject_key)
        .fetch_optional(&mut *tx)
        .await?;
    }

    // 3. Upsert thread if no existing thread matched.
    let thread_id = match existing_thread_id {
        Some(id) => id,
        None => {
            let thread_meta = serde_json::json!({
                "subjectKey": subject_key,
                "imapUid": msg.uid,
            });
            sqlx::query_scalar(
                r#"
                INSERT INTO inbox_threads (
                    organization_id, email_account_id, social_account_id,
                    platform, channel, external_id,
                    participant_external_id, participant_name,
                    subject, status, unread_count,
                    last_message_at, last_message_preview, metadata
                )
                VALUES (
                    $1, $2, NULL,
                    'email'::social_accounts_platform_enum,
                    'email'::inbox_channel_enum,
                    $3,
                    $4, $5,
                    $6, 'open'::inbox_thread_status_enum, 0,
                    $7, $8, $9
                )
                ON CONFLICT (email_account_id, external_id) WHERE email_account_id IS NOT NULL
                DO UPDATE SET updated_at = NOW()
                RETURNING id
                "#,
            )
            .bind(account.organization_id)
            .bind(account.id)
            .bind(&msg_external_id)
            .bind(&sender_email)
            .bind(&sender_name)
            .bind(&msg.subject)
            .bind(msg.received_at)
            .bind(&preview)
            .bind(&thread_meta)
            .fetch_one(&mut *tx)
            .await?
        }
    };

    // 4. Insert message idempotently on (thread_id, external_id).
    let msg_meta = serde_json::json!({
        "imapUid": msg.uid,
        "subject": msg.subject,
        "from": sender_email,
    });
    let inserted_id: Option<Uuid> = sqlx::query_scalar(
        r#"
        INSERT INTO inbox_messages (
            thread_id, organization_id, external_id,
            direction, author_name, author_external_id,
            text, media_urls, parent_external_id,
            status, sent_at, metadata
        )
        VALUES (
            $1, $2, $3,
            $4::inbox_message_direction_enum, $5, $6,
            $7, '[]'::jsonb, $8,
            $9::inbox_message_status_enum, $10, $11
        )
        ON CONFLICT (thread_id, external_id) DO NOTHING
        RETURNING id
        "#,
    )
    .bind(thread_id)
    .bind(account.organization_id)
    .bind(&msg_external_id)
    .bind(direction)
    .bind(&sender_name)
    .bind(&sender_email)
    .bind(&msg.body_text)
    .bind(&parent_external_id)
    .bind(msg_status)
    .bind(msg.received_at)
    .bind(&msg_meta)
    .fetch_optional(&mut *tx)
    .await?;

    let is_new = inserted_id.is_some();
    if is_new {
        let unread_delta: i32 = if is_outbound { 0 } else { 1 };
        sqlx::query(
            r#"
            UPDATE inbox_threads
               SET unread_count = unread_count + $2,
                   status = CASE WHEN $2 > 0 THEN 'open'::inbox_thread_status_enum ELSE status END,
                   last_message_at = GREATEST(COALESCE(last_message_at, $3), $3),
                   last_message_preview = CASE
                       WHEN last_message_at IS NULL OR $3 >= last_message_at THEN $4
                       ELSE last_message_preview
                   END,
                   updated_at = NOW()
             WHERE id = $1
            "#,
        )
        .bind(thread_id)
        .bind(unread_delta)
        .bind(msg.received_at)
        .bind(&preview)
        .execute(&mut *tx)
        .await?;
    }

    tx.commit().await?;
    Ok(is_new)
}

fn truncate_chars(input: &str, max_chars: usize) -> String {
    input.chars().take(max_chars).collect()
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_xoauth2_per_sasl_spec() {
        let encoded = encode_xoauth2("user@example.com", "ya29.secret-token");
        let decoded = B64.decode(&encoded).expect("valid base64");
        assert_eq!(
            String::from_utf8(decoded).expect("valid utf8"),
            "user=user@example.com\x01auth=Bearer ya29.secret-token\x01\x01"
        );
    }

    #[test]
    fn parses_rfc2822_headers_including_folded_lines() {
        let raw = concat!(
            "From: \"Alice Smith\" <alice@example.com>\r\n",
            "Subject: Quarterly Marketing\r\n",
            " Report\r\n",
            "\t2026 Q3\r\n",
            "Message-ID: <abc123@example.com>\r\n",
            "In-Reply-To: <prev456@example.com>\r\n",
            "References: <root@example.com>\r\n",
            " <prev456@example.com>\r\n",
            "\r\n",
            "Body line that must not be parsed: ignored\r\n",
        );

        let headers = parse_rfc2822_headers(raw);
        assert_eq!(
            headers.get("from").map(String::as_str),
            Some("\"Alice Smith\" <alice@example.com>")
        );
        assert_eq!(
            headers.get("subject").map(String::as_str),
            Some("Quarterly Marketing Report 2026 Q3")
        );
        assert_eq!(
            headers.get("message-id").map(String::as_str),
            Some("<abc123@example.com>")
        );
        assert_eq!(
            headers.get("in-reply-to").map(String::as_str),
            Some("<prev456@example.com>")
        );
        assert_eq!(
            headers.get("references").map(String::as_str),
            Some("<root@example.com> <prev456@example.com>")
        );
        assert!(!headers.contains_key("body line that must not be parsed"));
    }

    #[test]
    fn extracts_sender_email_and_display_name() {
        assert_eq!(
            extract_sender("Alice Smith <Alice@Example.COM>"),
            (
                "alice@example.com".to_string(),
                Some("Alice Smith".to_string())
            )
        );
        assert_eq!(
            extract_sender("\"Smith, Alice\" <alice@example.com>"),
            (
                "alice@example.com".to_string(),
                Some("Smith, Alice".to_string())
            )
        );
        assert_eq!(
            extract_sender("<bob@example.com>"),
            ("bob@example.com".to_string(), None)
        );
        assert_eq!(
            extract_sender("bob@example.com"),
            ("bob@example.com".to_string(), None)
        );
        assert_eq!(
            extract_sender("carol@example.com (Carol Danvers)"),
            (
                "carol@example.com".to_string(),
                Some("Carol Danvers".to_string())
            )
        );
        assert_eq!(
            extract_sender("First <first@example.com>, Second <second@example.com>"),
            ("first@example.com".to_string(), Some("First".to_string()))
        );
        assert_eq!(extract_sender(""), (String::new(), None));
    }

    #[test]
    fn normalizes_subject_thread_keys() {
        assert_eq!(
            normalize_subject_thread_key("Re: Pricing Question"),
            "pricing question"
        );
        assert_eq!(
            normalize_subject_thread_key("RE: Fwd: Fw:  Re[2]:  Pricing   Question "),
            "pricing question"
        );
        assert_eq!(
            normalize_subject_thread_key("Regarding your invoice"),
            "regarding your invoice"
        );
        assert_eq!(
            normalize_subject_thread_key("🎉 Launch Party"),
            "🎉 launch party"
        );
        assert_eq!(normalize_subject_thread_key("   "), "");
    }

    #[test]
    fn parses_uid_search_responses() {
        let resp = "* SEARCH 105 101 204 105\r\n* SEARCH 300\r\nA003 OK SEARCH completed\r\n";
        assert_eq!(parse_uid_search_response(resp), vec![101, 105, 204, 300]);

        let empty = "* SEARCH\r\nA003 OK SEARCH completed\r\n";
        assert!(parse_uid_search_response(empty).is_empty());
    }

    #[test]
    fn parses_imap_fetch_response_with_literals() {
        let header_block = concat!(
            "From: Jane Doe <jane@example.com>\r\n",
            "Subject: Re: Demo Request\r\n",
            "Message-ID: <m-401@example.com>\r\n",
            "In-Reply-To: <m-400@soocify.app>\r\n",
            "\r\n"
        );
        let body_block = "Thanks for reaching out!\r\nSee you Thursday (at 2pm).";
        let raw = format!(
            "* 12 FETCH (UID 401 INTERNALDATE \"17-Jul-2025 14:22:10 +0000\" \
             BODY[HEADER.FIELDS (FROM TO SUBJECT DATE MESSAGE-ID IN-REPLY-TO REFERENCES)] {{{}}}\r\n\
             {} BODY[TEXT] {{{}}}\r\n{})\r\nA004 OK UID FETCH completed\r\n",
            header_block.len(),
            header_block,
            body_block.len(),
            body_block
        );

        let msgs = parse_imap_fetch_response(raw.as_bytes());
        assert_eq!(msgs.len(), 1);
        let msg = &msgs[0];
        assert_eq!(msg.uid, 401);
        assert_eq!(msg.message_id, "<m-401@example.com>");
        assert_eq!(msg.in_reply_to.as_deref(), Some("<m-400@soocify.app>"));
        assert_eq!(msg.from_email, "jane@example.com");
        assert_eq!(msg.from_name.as_deref(), Some("Jane Doe"));
        assert_eq!(msg.subject, "Re: Demo Request");
        assert_eq!(
            msg.body_text,
            "Thanks for reaching out!\nSee you Thursday (at 2pm)."
        );
        assert_eq!(msg.received_at.year(), 2025);
        assert_eq!(msg.received_at.month(), 7);
        assert_eq!(msg.received_at.day(), 17);
    }
}
