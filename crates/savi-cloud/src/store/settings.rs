use super::SettingRow;

/// A stored leaf: dotted key + typed scalar + LWW meta. All leaves of one
/// top-level key share a `version` and `updated_at_ms` (they are written
/// atomically).
#[derive(Debug, Clone)]
pub(crate) struct Leaf {
    pub key: String,
    pub value: String,
    pub value_type: String,
    pub version: i64,
    pub updated_at_ms: i64,
}

/// Flatten a setting value into `(dotted_key, scalar_text, type)` leaves. A
/// scalar yields one leaf keyed exactly `top_key`; an object recurses with
/// dotted keys. Arrays are rejected — settings are objects of scalars.
pub(crate) fn flatten(
    top_key: &str,
    value: &serde_json::Value,
) -> Result<Vec<(String, String, &'static str)>, String> {
    let mut out = Vec::new();
    flatten_into(top_key, value, &mut out)?;
    Ok(out)
}

fn flatten_into(
    key: &str,
    value: &serde_json::Value,
    out: &mut Vec<(String, String, &'static str)>,
) -> Result<(), String> {
    use serde_json::Value;
    match value {
        Value::Object(map) => {
            for (k, v) in map {
                flatten_into(&format!("{key}.{k}"), v, out)?;
            }
            Ok(())
        }
        Value::Bool(b) => {
            out.push((key.to_string(), b.to_string(), "bool"));
            Ok(())
        }
        Value::Number(n) => {
            out.push((key.to_string(), n.to_string(), "number"));
            Ok(())
        }
        Value::String(s) => {
            out.push((key.to_string(), s.clone(), "string"));
            Ok(())
        }
        Value::Null => {
            out.push((key.to_string(), String::new(), "null"));
            Ok(())
        }
        Value::Array(_) => Err("settings values cannot contain arrays".into()),
    }
}

/// Rebuild a typed scalar leaf back into a JSON value.
pub(super) fn leaf_to_json(value: &str, value_type: &str) -> serde_json::Value {
    use serde_json::Value;
    match value_type {
        "bool" => Value::Bool(value == "true"),
        "number" => value
            .parse::<i64>()
            .map(Value::from)
            .or_else(|_| value.parse::<f64>().map(Value::from))
            .unwrap_or(Value::Null),
        "string" => Value::String(value.to_string()),
        _ => Value::Null, // "null" and any unknown tag
    }
}

fn insert_path(
    map: &mut serde_json::Map<String, serde_json::Value>,
    path: &str,
    value: serde_json::Value,
) {
    match path.split_once('.') {
        None => {
            map.insert(path.to_string(), value);
        }
        Some((head, rest)) => {
            let entry = map.entry(head.to_string()).or_insert_with(|| {
                serde_json::Value::Object(Default::default())
            });
            if let serde_json::Value::Object(child) = entry {
                insert_path(child, rest, value);
            }
        }
    }
}

/// Reassemble the leaves of ONE top-level key into its nested value. A single
/// leaf keyed exactly `top_key` is a scalar; otherwise dotted keys build
/// objects.
pub(super) fn reassemble(top_key: &str, leaves: &[Leaf]) -> serde_json::Value {
    if leaves.len() == 1 && leaves[0].key == top_key {
        return leaf_to_json(&leaves[0].value, &leaves[0].value_type);
    }
    let prefix = format!("{top_key}.");
    let mut root = serde_json::Map::new();
    for leaf in leaves {
        let path = leaf.key.strip_prefix(&prefix).unwrap_or(&leaf.key);
        insert_path(
            &mut root,
            path,
            leaf_to_json(&leaf.value, &leaf.value_type),
        );
    }
    serde_json::Value::Object(root)
}

/// Build the returned `SettingRow` from a top-level key's current leaves. Empty
/// leaves (an empty object was stored) reassemble to `{}`; `fallback_*` seed
/// the meta so a just-applied empty write still reports a sane
/// version/timestamp.
pub(super) fn setting_row_from_leaves(
    top_key: &str,
    leaves: &[Leaf],
    fallback_version: i64,
    fallback_ts: i64,
) -> SettingRow {
    SettingRow {
        value: reassemble(top_key, leaves),
        version: leaves
            .iter()
            .map(|l| l.version)
            .max()
            .unwrap_or(fallback_version),
        updated_at_ms: leaves
            .iter()
            .map(|l| l.updated_at_ms)
            .max()
            .unwrap_or(fallback_ts),
    }
}

/// The top-level key a leaf belongs to (`audioSync.enabled` → `audioSync`).
pub(super) fn top_key_of(leaf_key: &str) -> &str {
    leaf_key.split('.').next().unwrap_or(leaf_key)
}
