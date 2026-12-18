use crate::edits::{can_refresh, parse_script, ParsedStatement};
use serde::Serialize;
use sqlparser::ast::{Statement, TransactionAccessMode, TransactionMode};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunPlan {
    sql: String,
    count: usize,
    writes: bool,
    warning: Option<String>,
}

// Use the same parsed boundaries for the editor and execution. A SELECT
// may still call a function, so the database also enforces read-only runs.
pub fn needs_write_access(statement: &ParsedStatement) -> bool {
    match statement.ast() {
        Some(Statement::Query(q)) => !can_refresh(statement) || !q.locks.is_empty(),
        Some(Statement::StartTransaction { modes, .. }) => modes.contains(
            &TransactionMode::AccessMode(TransactionAccessMode::ReadWrite),
        ),
        Some(
            Statement::Commit { .. }
            | Statement::Rollback { .. }
            | Statement::Set(_)
            | Statement::ShowVariable { .. }
            | Statement::Explain {
                analyze: false,
                options: None,
                ..
            },
        ) => false,
        _ => true,
    }
}

fn warning(statement: &ParsedStatement) -> Option<&'static str> {
    match statement.ast() {
        Some(Statement::Delete(d)) if d.selection.is_none() => {
            Some("DELETE has no WHERE clause and could remove every row.")
        }
        Some(Statement::Update(u)) if u.selection.is_none() => {
            Some("UPDATE has no WHERE clause and could change every row.")
        }
        Some(Statement::Truncate(_)) => Some("TRUNCATE removes all rows from the targeted tables."),
        Some(Statement::Drop { .. }) => {
            Some("DROP removes database objects and can delete their data.")
        }
        Some(Statement::Query(_)) if !can_refresh(statement) => {
            Some("This query includes a write or creates a table.")
        }
        None => Some("This DO block runs procedural code that may change data."),
        _ => None,
    }
}

/// A missing cursor means an explicit selection or Run all. CodeMirror offsets
/// count UTF-16 code units, whereas Rust slices use byte offsets.
#[tauri::command]
pub fn plan_run(sql: String, cursor: Option<usize>) -> Result<RunPlan, String> {
    let parsed = parse_script(&sql)?;
    let picked = if let Some(position) = cursor.filter(|_| parsed.len() > 1) {
        let mut units = 0;
        let offset = sql
            .char_indices()
            .find_map(|(byte, ch)| {
                units += ch.len_utf16();
                (units > position).then_some(byte)
            })
            .unwrap_or(sql.len());
        let mut in_block = false;
        let mut found = None;
        for (i, (text, stmt)) in parsed.iter().enumerate() {
            if matches!(stmt.ast(), Some(Statement::StartTransaction { .. })) {
                in_block = true;
            }
            let start = text.as_ptr() as usize - sql.as_ptr() as usize;
            let end = start + text.len();
            let after_semicolon = offset == end + 1
                && sql.as_bytes().get(end) == Some(&b';')
                && parsed
                    .get(i + 1)
                    .is_none_or(|(next, _)| next.as_ptr() != sql[offset..].as_ptr());
            if (start..=end).contains(&offset) || after_semicolon {
                if in_block {
                    return Err(
                        "Select the complete transaction or use Run all. No SQL ran.".into(),
                    );
                }
                found = Some(i);
                break;
            }
            if matches!(
                stmt.ast(),
                Some(Statement::Commit { .. } | Statement::Rollback { .. })
            ) {
                in_block = false;
            }
        }
        let i = found.ok_or("Place the cursor inside a statement or select the SQL to run.")?;
        &parsed[i..=i]
    } else {
        &parsed[..]
    };
    Ok(RunPlan {
        sql: if cursor.is_some() {
            picked[0].0.to_owned()
        } else {
            sql.trim().to_owned()
        },
        count: picked.len(),
        writes: picked.iter().any(|(_, stmt)| needs_write_access(stmt)),
        warning: picked
            .iter()
            .find_map(|(_, stmt)| warning(stmt).map(str::to_owned)),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn selects_only_the_statement_under_the_cursor() {
        let sql = "SELECT '🌊;'; /* ; */ SELECT 2; DELETE FROM thing;";
        let cursor = sql[..sql.find('2').unwrap()].encode_utf16().count();
        let plan = plan_run(sql.into(), Some(cursor)).unwrap();
        assert_eq!(plan.sql, "SELECT 2");
        assert!(!plan.writes);
        assert_eq!(
            plan_run(sql.into(), Some(cursor + 2)).unwrap().sql,
            "SELECT 2"
        );
        assert!(plan_run(sql.into(), Some(16)).is_err());
        let script = plan_run(sql.into(), None).unwrap();
        assert!(script.writes && script.warning.unwrap().contains("WHERE"));
        assert_eq!(script.count, 3);
        assert_eq!(
            plan_run("SELECT 1;SELECT 2;".into(), Some(9)).unwrap().sql,
            "SELECT 2"
        );
    }

    #[test]
    fn never_pulls_a_statement_out_of_a_transaction() {
        let block = "BEGIN; DELETE FROM products; ROLLBACK;";
        assert!(plan_run(block.into(), Some(10)).is_err());
        assert_eq!(plan_run(block.into(), None).unwrap().count, 3);
    }

    #[test]
    fn reviews_writes_even_when_hidden_behind_comments_or_ctes() {
        for sql in [
            "-- select\nupdate products set stock=0",
            "WITH old AS (DELETE FROM products RETURNING *) SELECT * FROM old",
            "DO $$ BEGIN NULL; END $$",
            "TRUNCATE products",
            "DROP TABLE products",
        ] {
            let plan = plan_run(sql.into(), None).unwrap();
            assert!(plan.writes && plan.warning.is_some(), "{sql}");
        }
        let one = plan_run("UPDATE products SET stock=1 WHERE id=2".into(), None).unwrap();
        assert!(one.writes && one.warning.is_none());
        assert!(
            !plan_run("SELECT 'DELETE FROM products'".into(), None)
                .unwrap()
                .writes
        );
    }
}
