//! The sealed transcript object, byte-compatible with the agent's (python-agent
//! `transcription/sealed.py`): `{"entries","formatted","numbered","stats"}` in an XEF1 container.
//! Formatting is a line-for-line port, so summaries and citations read the same.

use regex::Regex;
use serde_json::{Value, json};
use std::collections::HashSet;
use std::sync::LazyLock;

/// Same as the backend's TRANSCRIPT_CONSOLIDATION_GAP_SECONDS.
const CONSOLIDATION_GAP_SECONDS: f64 = 30.0;
const NO_TRANSCRIPT: &str = "No transcript available.";
/// Object metadata the backend reads without opening the object.
pub const STATS_METADATA: &str = "xyne-transcript-stats";
pub const WRAPPED_KEY_METADATA: &str = "xyne-wrapped-key";
static LINE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^\[(\d{1,2}:\d{2}(?::\d{2})?)\]\s*(.+?):\s*([\s\S]*)$").unwrap());

pub fn sealed_path(safe_call_id: &str) -> String {
    format!("transcriptions/{safe_call_id}.sealed")
}

/// The call id as the agent names its objects: anything but `[A-Za-z0-9_-]` becomes `_`.
pub fn safe_call_id(call_id: &str) -> String {
    call_id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect()
}

/// One transcribed utterance, in the agent's entry and caption shape.
pub fn entry(user: &str, text: &str, at: f64, participant_identity: &str) -> Value {
    json!({ "user": user, "text": text, "timestamp": at, "spoken_at": at, "participant_identity": participant_identity })
}

/// The plaintext of the object for these entries, and its stats (counts only).
pub fn document(entries: &[Value]) -> (Vec<u8>, Value) {
    let mut stats = stats(entries);
    let formatted = if entries.is_empty() {
        String::new()
    } else {
        format(entries)
    };
    let numbered = number_segments(&formatted);
    stats["segmentCount"] = json!(
        formatted
            .split('\n')
            .filter(|l| LINE.is_match(l.trim_end()))
            .count()
    );
    let doc =
        json!({ "entries": entries, "formatted": formatted, "numbered": numbered, "stats": stats });
    (serde_json::to_vec(&doc).expect("json"), stats)
}

fn timestamp(e: &Value) -> f64 {
    e["timestamp"].as_f64().unwrap_or(0.0)
}

fn text(e: &Value) -> &str {
    e["text"].as_str().unwrap_or("")
}

/// Consecutive entries from the same speaker within the gap become one.
fn consolidate(entries: &[Value]) -> Vec<Value> {
    let mut out: Vec<Value> = Vec::new();
    for e in entries {
        match out.last_mut() {
            Some(cur)
                if e["user"] == cur["user"]
                    && timestamp(e) - timestamp(cur) <= CONSOLIDATION_GAP_SECONDS =>
            {
                cur["text"] = json!(format!("{} {}", text(cur), text(e)).trim());
            }
            _ => out.push(e.clone()),
        }
    }
    out
}

/// Python's `math.floor(x % m)`: `%` takes the sign of the divisor.
fn floor_mod(x: f64, m: f64) -> i64 {
    x.rem_euclid(m).floor() as i64
}

fn format_timestamp(s: f64) -> String {
    let hours = (s / 3600.0).floor() as i64;
    let (minutes, seconds) = (floor_mod(s, 3600.0) / 60, floor_mod(s, 60.0));
    if hours > 0 {
        format!("{hours:02}:{minutes:02}:{seconds:02}")
    } else {
        format!("{minutes:02}:{seconds:02}")
    }
}

/// `[mm:ss] Speaker: text` lines, as the backend's transcriptService.formatTranscript.
fn format(entries: &[Value]) -> String {
    let consolidated = consolidate(entries);
    let Some(first) = consolidated.first().map(timestamp) else {
        return NO_TRANSCRIPT.into();
    };
    consolidated
        .iter()
        .map(|e| {
            let speaker = e["user"]
                .as_str()
                .filter(|u| !u.is_empty())
                .unwrap_or("Unknown");
            format!(
                "[{}] {speaker}: {}\n",
                format_timestamp(timestamp(e) - first),
                text(e)
            )
        })
        .collect()
}

/// Each line prefixed by its segment number, as callDocumentService.numberTranscriptSegments.
fn number_segments(formatted: &str) -> String {
    let mut n = 0;
    let lines: Vec<String> = formatted
        .split('\n')
        .map(|raw| match LINE.captures(raw.trim_end()) {
            Some(c) => {
                n += 1;
                format!("[{n}] [{}] {}: {}", &c[1], &c[2], &c[3])
            }
            None => raw.to_owned(),
        })
        .collect();
    lines.join("\n")
}

fn stats(entries: &[Value]) -> Value {
    let times: Vec<f64> = entries
        .iter()
        .filter_map(|e| e["timestamp"].as_f64())
        .collect();
    let first = times.iter().copied().reduce(f64::min);
    let last = times.iter().copied().reduce(f64::max);
    let speakers: HashSet<&str> = entries
        .iter()
        .filter_map(|e| e["user"].as_str().filter(|u| !u.is_empty()))
        .collect();
    json!({
        "entryCount": entries.len(),
        "speakerCount": speakers.len(),
        "charCount": entries.iter().map(|e| text(e).chars().count()).sum::<usize>(),
        "durationSeconds": match (first, last) { (Some(f), Some(l)) => json!(((l - f) * 1000.0).round() / 1000.0), _ => json!(0) },
        "firstTimestamp": first,
        "lastTimestamp": last,
    })
}

/// Entries in time order, without one the transcript already holds (a resent frame, or another
/// pod's copy of the same utterance).
pub fn merge(into: &mut Vec<Value>, e: Value) -> bool {
    let duplicate = into.iter().any(|x| {
        x["participant_identity"] == e["participant_identity"]
            && x["text"] == e["text"]
            && (timestamp(x) - timestamp(&e)).abs() < 5.0
    });
    if !duplicate {
        let at = into.partition_point(|x| timestamp(x) <= timestamp(&e));
        into.insert(at, e);
    }
    !duplicate
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Expected values from the agent's sealed.py for the same entries.
    #[test]
    fn matches_the_agents_formatting() {
        let entries = vec![
            entry("Asha", "Let's ship it Friday.", 1000.0, "a"),
            entry("Asha", "And tell QA.", 1002.5, "a"),
            entry("", "hm", 1040.2, "x"),
            entry("Ravi", "Okay", 4700.9, "r"),
        ];
        let (doc, stats) = document(&entries);
        let doc: Value = serde_json::from_slice(&doc).unwrap();
        assert_eq!(
            doc["formatted"],
            "[00:00] Asha: Let's ship it Friday. And tell QA.\n[00:40] Unknown: hm\n[01:01:40] Ravi: Okay\n"
        );
        assert_eq!(
            doc["numbered"],
            "[1] [00:00] Asha: Let's ship it Friday. And tell QA.\n[2] [00:40] Unknown: hm\n[3] [01:01:40] Ravi: Okay\n"
        );
        assert_eq!(
            stats,
            json!({"entryCount":4,"speakerCount":2,"charCount":39,"durationSeconds":3700.9,"firstTimestamp":1000.0,"lastTimestamp":4700.9,"segmentCount":3})
        );
    }

    #[test]
    fn an_empty_transcript_has_no_lines() {
        let (doc, stats) = document(&[]);
        assert_eq!(
            serde_json::from_slice::<Value>(&doc).unwrap()["formatted"],
            ""
        );
        assert_eq!(stats["durationSeconds"], 0);
        assert_eq!(stats["firstTimestamp"], Value::Null);
    }

    #[test]
    fn earlier_than_the_first_line_wraps_like_python() {
        assert_eq!(format_timestamp(-0.5), "59:59");
    }

    #[test]
    fn merge_orders_by_time_and_drops_duplicates() {
        let mut t = vec![entry("A", "one", 10.0, "a"), entry("A", "three", 30.0, "a")];
        assert!(merge(&mut t, entry("B", "two", 20.0, "b")));
        assert!(!merge(&mut t, entry("B", "two", 21.0, "b")));
        assert_eq!(
            t.iter().map(|e| text(e)).collect::<Vec<_>>(),
            ["one", "two", "three"]
        );
    }

    #[test]
    fn safe_ids_match_the_agent() {
        assert_eq!(safe_call_id("abc-1_2.x/y"), "abc-1_2_x_y");
    }
}
