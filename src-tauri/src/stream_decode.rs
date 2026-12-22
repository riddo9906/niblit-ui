//! Incremental decoders for streamed local-model responses.
//!
//! The desktop used to buffer the whole HTTP response before it emitted a
//! single frame. A slow model, or a task that ran longer than the socket read
//! timeout, then lost the entire answer. These decoders let the command emit
//! each frame the moment its bytes arrive, and keep a frame that is split
//! across two socket reads intact.

use serde_json::Value;

/// Removes HTTP chunked-transfer framing one piece at a time and returns the
/// body bytes that are complete.
#[derive(Default)]
pub struct ChunkedBodyDecoder {
    raw: Vec<u8>,
    /// Bytes still expected for the chunk that is being read.
    remaining: Option<usize>,
    done: bool,
}

impl ChunkedBodyDecoder {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn push(&mut self, data: &[u8]) -> Vec<u8> {
        self.raw.extend_from_slice(data);
        let mut out = Vec::new();
        loop {
            if self.done {
                self.raw.clear();
                break;
            }
            match self.remaining {
                None => {
                    let Some(pos) = find(&self.raw, b"\r\n") else {
                        break;
                    };
                    let header = String::from_utf8_lossy(&self.raw[..pos]).to_string();
                    self.raw.drain(..pos + 2);
                    let size_text = header.split(';').next().unwrap_or("0").trim();
                    let size = usize::from_str_radix(size_text, 16).unwrap_or(0);
                    if size == 0 {
                        self.done = true;
                    } else {
                        self.remaining = Some(size);
                    }
                }
                Some(need) => {
                    // The chunk's trailing CRLF must arrive before the chunk is
                    // reported complete, so the next size line stays in step.
                    if self.raw.len() < need + 2 {
                        break;
                    }
                    out.extend_from_slice(&self.raw[..need]);
                    self.raw.drain(..need + 2);
                    self.remaining = None;
                }
            }
        }
        out
    }

    pub fn finished(&self) -> bool {
        self.done
    }
}

/// Splits a byte stream into complete lines and keeps any partial line for the
/// next call.
#[derive(Default)]
pub struct LineDecoder {
    pending: Vec<u8>,
}

impl LineDecoder {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn push(&mut self, data: &[u8]) -> Vec<String> {
        self.pending.extend_from_slice(data);
        let mut lines = Vec::new();
        while let Some(pos) = find(&self.pending, b"\n") {
            let mut line: Vec<u8> = self.pending.drain(..pos + 1).collect();
            line.pop();
            if line.last() == Some(&b'\r') {
                line.pop();
            }
            lines.push(String::from_utf8_lossy(&line).to_string());
        }
        lines
    }
}

fn find(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|w| w == needle)
}

/// One frame of model output, independent of the wire format.
#[derive(Debug, Default, PartialEq)]
pub struct StreamFrame {
    pub thinking: String,
    pub content: String,
    pub tool_calls: Vec<Value>,
    pub done: bool,
    pub error: Option<String>,
}

/// True when the endpoint speaks the OpenAI chat-completions protocol
/// (`/v1/chat/completions`) rather than Ollama's `/api/chat`.
pub fn is_openai_endpoint(endpoint: &str) -> bool {
    let trimmed = endpoint.trim().trim_end_matches('/');
    trimmed.ends_with("/v1") || trimmed.contains("/v1/")
}

/// Reads one wire line and returns a frame, or `None` for a line that carries
/// no data (a blank keep-alive, an SSE comment, or `[DONE]`).
///
/// `done` is reported by the caller for `[DONE]`, so this returns `None` there
/// and the caller finishes the stream.
pub fn parse_frame(line: &str, openai: bool) -> Option<StreamFrame> {
    let trimmed = line.trim();
    if trimmed.is_empty() || trimmed.starts_with(':') {
        return None;
    }
    let payload = if openai {
        let rest = trimmed.strip_prefix("data:")?;
        rest.trim()
    } else {
        trimmed
    };
    if payload.is_empty() || payload == "[DONE]" {
        return None;
    }
    let parsed: Value = serde_json::from_str(payload).ok()?;

    let mut frame = StreamFrame::default();
    if let Some(err) = parsed.get("error") {
        frame.error = Some(match err {
            Value::String(text) => text.clone(),
            other => other.get("message").and_then(Value::as_str).unwrap_or("model error").to_string(),
        });
        return Some(frame);
    }

    if openai {
    let choice = parsed.get("choices").and_then(|c| c.get(0));
        if let Some(delta) = choice.and_then(|c| c.get("delta")) {
            frame.thinking = delta
                .get("reasoning_content")
                .or_else(|| delta.get("reasoning"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            frame.content = delta
                .get("content")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            frame.tool_calls = delta
                .get("tool_calls")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
        }
        frame.done = choice
            .and_then(|c| c.get("finish_reason"))
            .and_then(Value::as_str)
            .is_some();
    } else {
        if let Some(message) = parsed.get("message") {
            frame.thinking = message
                .get("thinking")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            frame.content = message
                .get("content")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            frame.tool_calls = message
                .get("tool_calls")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
        }
        frame.done = parsed.get("done").and_then(Value::as_bool).unwrap_or(false);
    }

    if frame.thinking.is_empty() && frame.content.is_empty() && frame.tool_calls.is_empty() && !frame.done {
        return None;
    }
    Some(frame)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chunked_body_survives_a_split_size_line() {
        let mut decoder = ChunkedBodyDecoder::new();
        assert!(decoder.push(b"0").is_empty());
        let out = decoder.push(b"a\r\nabcdefghij\r\n0\r\n\r\n");
        assert_eq!(String::from_utf8(out).unwrap(), "abcdefghij");
        assert!(decoder.finished());
    }

    #[test]
    fn chunked_body_waits_for_the_trailing_crlf() {
        let mut decoder = ChunkedBodyDecoder::new();
        assert!(decoder.push(b"4\r\nabcd").is_empty());
        let out = decoder.push(b"\r\n3\r\nabc\r\n");
        assert_eq!(String::from_utf8(out).unwrap(), "abcdabc");
    }

    #[test]
    fn chunked_body_handles_many_small_chunks() {
        let mut decoder = ChunkedBodyDecoder::new();
        let mut out = Vec::new();
        for piece in ["1\r\n{\r\n", "1\r\na\r\n", "0\r\n\r\n"] {
            out.extend(decoder.push(piece.as_bytes()));
        }
        assert_eq!(String::from_utf8(out).unwrap(), "{a");
    }

    #[test]
    fn line_decoder_keeps_a_partial_frame() {
        let mut decoder = LineDecoder::new();
        assert_eq!(decoder.push(b"{\"a\":1}\n{\"b\":"), vec!["{\"a\":1}".to_string()]);
        assert_eq!(decoder.push(b"2}\n"), vec!["{\"b\":2}".to_string()]);
    }

    #[test]
    fn line_decoder_strips_carriage_returns() {
        let mut decoder = LineDecoder::new();
        assert_eq!(decoder.push(b"one\r\ntwo\r\n"), vec!["one".to_string(), "two".to_string()]);
    }

    #[test]
    fn ollama_frames_carry_content_thinking_and_tools() {
        let frame = parse_frame(
            r#"{"message":{"content":"hi","thinking":"plan"},"done":false}"#,
            false,
        )
        .expect("frame");
        assert_eq!(frame.content, "hi");
        assert_eq!(frame.thinking, "plan");
        assert!(!frame.done);

        let done = parse_frame(
            r#"{"message":{"content":""},"done":true}"#,
            false,
        )
        .expect("done frame");
        assert!(done.done);
    }

    #[test]
    fn openai_frames_are_read_from_data_lines() {
        let frame = parse_frame(
            r#"data: {"choices":[{"delta":{"content":"ok"},"finish_reason":null}]}"#,
            true,
        )
        .expect("frame");
        assert_eq!(frame.content, "ok");
        assert!(parse_frame("data: [DONE]", true).is_none());
        assert!(parse_frame(": keep-alive", true).is_none());
    }

    #[test]
    fn an_error_frame_is_reported_not_ignored() {
        let frame = parse_frame(r#"{"error":{"message":"model not found"}}"#, false).expect("frame");
        assert_eq!(frame.error.as_deref(), Some("model not found"));
    }

    #[test]
    fn endpoint_kind_is_read_from_the_path() {
        assert!(is_openai_endpoint("http://127.0.0.1:8766/v1"));
        assert!(is_openai_endpoint("http://127.0.0.1:8766/v1/"));
        assert!(!is_openai_endpoint("http://127.0.0.1:11435"));
    }
}
