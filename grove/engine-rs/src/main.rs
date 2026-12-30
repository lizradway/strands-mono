//! The decision service on Dogwood's own durable engine.
//!
//! The wasm binding keeps no history, so the plugin writes the group diary
//! itself and replays it before every decision. This binary is the other half of
//! that trade: `dogwood-local-engine` owns the log, appends an event durably
//! before deciding it, and resumes after a restart with the history it had.
//!
//! Two things the wasm path needs and this one does not. Scope no longer picks
//! an event schema: every rule compiles under the unpinned one and names the
//! principals it means, so there is **one** log rather than one per scope. And
//! advice no longer needs a second pass: one decision carries the policies that
//! caused it, so a denial whose every cause is advisory is reported and allowed.
//!
//! Reads one JSON request per line on stdin and answers on stdout, so the
//! verdicts can be diffed against the wasm path before anything depends on it.

use std::io::{BufRead, Write};

use dogwood_language::{Event, Value as DogwoodValue};
use dogwood_local_engine::{DurableTemporalEngine, Outcome};
use serde_json::{Map, Value, json};

/// Annotation marking a rule whose denial is reported rather than enforced.
const ADVICE: &str = "advice";

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<String> = std::env::args().collect();
    let store = arg(&args, "--store").ok_or("--store <dir> is required")?;
    let rules = arg(&args, "--rules").ok_or("--rules <dir> is required")?;
    let action_schema = std::fs::read_to_string(arg(&args, "--action-schema").ok_or("--action-schema <file>")?)?;
    let event_schema = arg(&args, "--event-schema").map(std::fs::read_to_string).transpose()?;

    // Snapshot every 256 events: recovery replays only the tail after the last one.
    let mut engine = DurableTemporalEngine::open(&store, 256).map_err(|error| error.to_string())?;
    engine
        .install(&policy_source(&rules)?, &action_schema, event_schema.as_deref(), None)
        .map_err(|error| error.to_string())?;

    let stdin = std::io::stdin();
    let mut stdout = std::io::stdout();
    for line in stdin.lock().lines() {
        let line = line?;
        if line.trim().is_empty() {
            continue;
        }
        let answer = decide(&mut engine, &serde_json::from_str(&line)?);
        writeln!(stdout, "{answer}")?;
        stdout.flush()?;
    }
    Ok(())
}

/// Every rule in the directory as one policy set, ordered by file name so an
/// install is reproducible.
fn policy_source(dir: &str) -> Result<String, Box<dyn std::error::Error>> {
    let mut paths: Vec<_> = std::fs::read_dir(dir)?
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "dw"))
        .collect();
    paths.sort();
    let mut sources = Vec::new();
    for path in paths {
        sources.push(std::fs::read_to_string(path)?);
    }
    Ok(sources.join("\n\n"))
}

/// Decides one call, or records one that already ran.
///
/// A request carries `action` (the fully qualified action id), `agent`, `kind`,
/// and the call's `input` fields. The verdict separates the policies that
/// enforce from the policies that only advise: a call is refused when any
/// enforcing policy caused the denial, and allowed with notes when all of them
/// are advisory.
fn decide(engine: &mut DurableTemporalEngine, request: &Value) -> Value {
    let action = request["action"].as_str().unwrap_or_default();
    let kind = request["kind"].as_str().unwrap_or("request");
    let mut event = Event::builder(action, kind).principal_for("User", request["agent"].as_str().unwrap_or("unknown"));
    if let Some(input) = request["input"].as_object() {
        event = fields(event, input);
    }

    let submitted = match engine.submit(event) {
        Ok(submitted) => submitted,
        Err(error) => return json!({ "error": error.to_string() }),
    };
    let Outcome::Decision(decision) = submitted.outcome else {
        return json!({ "recorded": submitted.offset });
    };

    let causes: Vec<_> = decision
        .diagnostics()
        .reason()
        .map(|policy| {
            json!({
                "id": policy.annotation_id().unwrap_or_default(),
                "statement": policy.annotation("statement").unwrap_or_default(),
                "advice": policy.annotation("status") == Some(ADVICE),
            })
        })
        .collect();
    let enforced: Vec<_> = causes.iter().filter(|cause| cause["advice"] != json!(true)).cloned().collect();

    json!({
        "offset": submitted.offset,
        "allowed": decision.allowed() || enforced.is_empty(),
        "denial": enforced.first(),
        "advice": causes.iter().filter(|cause| cause["advice"] == json!(true)).collect::<Vec<_>>(),
    })
}

/// Copies the call's arguments onto the event as `context.input.<name>`.
fn fields(event: dogwood_language::EventBuilder, input: &Map<String, Value>) -> dogwood_language::EventBuilder {
    let mut event = event;
    for (name, value) in input {
        if let Some(text) = value.as_str() {
            event = event.field("input", name, DogwoodValue::String(text.to_string()));
        }
    }
    event
}

/// The value of a `--flag value` pair.
fn arg(args: &[String], flag: &str) -> Option<String> {
    args.iter().position(|a| a == flag).and_then(|at| args.get(at + 1)).cloned()
}
