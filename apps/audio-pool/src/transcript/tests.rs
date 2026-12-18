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
