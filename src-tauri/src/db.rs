use crate::{
    edits::{self, ParsedStatement, TextParameter},
    model::*,
};
use futures_util::{pin_mut, TryStreamExt};
use postgres_native_tls::MakeTlsConnector;
use sqlparser::ast::{Statement, TransactionAccessMode, TransactionMode};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex as SyncMutex,
    },
    time::{Duration, Instant},
};
use tokio::sync::{mpsc::UnboundedReceiver, Mutex, RwLock};
use tokio_postgres::{
    error::DbError, types::ToSql, AsyncMessage, CancelToken, Client, Config, SimpleQueryMessage,
    Transaction,
};

const MAX_ROWS: usize = 1000;
const MAX_BYTES: usize = 8 * 1024 * 1024;
struct Operation {
    id: String,
    token: CancelToken,
    canceled: Arc<AtomicBool>,
}
type ActiveOperation = SyncMutex<Option<Operation>>;
struct Session {
    client: Mutex<Client>,
    profile: Profile,
    tls: MakeTlsConnector,
    active: ActiveOperation,
    snapshots: Mutex<VecDeque<Snapshot>>,
    // NOTICE and WARNING messages the driver task has received but no
    // statement has claimed yet. Drains happen under the client lock, so the
    // messages belong to the statement that just finished.
    notices: SyncMutex<UnboundedReceiver<DbError>>,
    driver: tokio::task::JoinHandle<()>,
}
impl Session {
    /// Takes every server message received so far, in arrival order.
    fn messages(&self) -> Vec<ServerMessage> {
        let Ok(mut notices) = self.notices.lock() else {
            return Vec::new();
        };
        let mut messages = Vec::new();
        while let Ok(notice) = notices.try_recv() {
            messages.push(server_message(notice));
        }
        messages
    }
}
impl Drop for Session {
    fn drop(&mut self) {
        self.driver.abort();
    }
}
struct ActiveGuard<'a>(&'a ActiveOperation);
impl Drop for ActiveGuard<'_> {
    fn drop(&mut self) {
        if let Ok(mut active) = self.0.lock() {
            *active = None;
        }
    }
}
#[derive(Default)]
pub struct Database {
    sessions: RwLock<HashMap<String, Arc<Session>>>,
}

fn error(err: tokio_postgres::Error) -> String {
    if let Some(db) = err.as_db_error() {
        if db.code().code() == "57014" {
            return "Query canceled or its time limit was reached.".into();
        }
        format!("{} (PostgreSQL {})", db.message(), db.code().code())
    } else {
        format!("Database connection error: {err}")
    }
}
fn server_message(notice: DbError) -> ServerMessage {
    ServerMessage {
        // The parsed severity is PostgreSQL's untranslated keyword; the plain
        // field may be localized on servers older than 9.6.
        severity: notice
            .parsed_severity()
            .map_or_else(|| notice.severity().to_owned(), |s| s.to_string()),
        message: notice.message().to_owned(),
        detail: notice.detail().map(str::to_owned),
        hint: notice.hint().map(str::to_owned),
    }
}
fn tls(profile: &Profile) -> Result<MakeTlsConnector, String> {
    let mut builder = native_tls::TlsConnector::builder();
    if profile.tls == "require" {
        builder
            .danger_accept_invalid_certs(true)
            .danger_accept_invalid_hostnames(true);
    }
    builder
        .build()
        .map(MakeTlsConnector::new)
        .map_err(|_| "Could not initialize secure connections.".into())
}

async fn start_transaction<'a>(
    client: &'a mut Client,
    read_only: bool,
    ast: &ParsedStatement,
) -> Result<Transaction<'a>, String> {
    let modes = match ast.ast() {
        Some(Statement::StartTransaction { modes, .. }) => modes.as_slice(),
        _ => &[],
    };
    if read_only
        && modes.contains(&TransactionMode::AccessMode(
            TransactionAccessMode::ReadWrite,
        ))
    {
        return Err(
            "This connection is in read-only mode; BEGIN READ WRITE is not allowed.".into(),
        );
    }
    // Preserve PostgreSQL's role/database defaults on writable profiles.
    let builder = client.build_transaction();
    let builder = if read_only {
        builder.read_only(true)
    } else {
        builder
    };
    let tx = builder.start().await.map_err(error)?;
    if !modes.is_empty() {
        // These modes are parser enums, not interpolated SQL text. Let PostgreSQL
        // validate them before any statement in this transaction executes.
        let modes = modes.iter().map(ToString::to_string).collect::<Vec<_>>();
        if let Err(err) = tx
            .batch_execute(&format!("SET TRANSACTION {}", modes.join(", ")))
            .await
        {
            let message = error(err);
            tx.rollback().await.map_err(error)?;
            return Err(message);
        }
    }
    Ok(tx)
}

fn statement_outcome(
    number: usize,
    ast: &ParsedStatement,
    result: Option<&QueryResult>,
    elapsed_ms: u128,
    messages: Vec<ServerMessage>,
) -> StatementOutcome {
    StatementOutcome {
        number,
        command: ast.command(),
        affected_rows: result.map_or(0, |r| r.affected_rows),
        returned_rows: result.map_or(0, |r| r.rows.len()),
        elapsed_ms,
        committed: false,
        messages,
    }
}

impl Database {
    async fn session(&self, id: &str) -> Result<Arc<Session>, String> {
        self.sessions
            .read()
            .await
            .get(id)
            .cloned()
            .ok_or("Connect to a database first.".into())
    }
    pub async fn connect(&self, profile: Profile, password: String) -> Result<(), String> {
        profile.validate()?;
        let mut config = Config::new();
        config
            .host(&profile.host)
            .port(profile.port)
            .dbname(&profile.database)
            .user(&profile.username)
            .password(password)
            .application_name("hey db")
            .connect_timeout(Duration::from_secs(10))
            .ssl_mode(if profile.tls == "disable" {
                tokio_postgres::config::SslMode::Disable
            } else {
                tokio_postgres::config::SslMode::Require
            });
        // PostgreSQL opens a separate connection for cancellation. Reuse this
        // session's TLS policy for both manual and result-limit cancellations.
        let tls = tls(&profile)?;
        let (client, mut connection) =
            tokio::time::timeout(Duration::from_secs(15), config.connect(tls.clone()))
                .await
                .map_err(|_| "Connection timed out after 15 seconds.")?
                .map_err(error)?;
        let (notices, receiver) = tokio::sync::mpsc::unbounded_channel();
        let driver = tokio::spawn(async move {
            // Awaiting the connection directly would log and drop every notice.
            // Polling it message by message keeps them; the task still ends
            // when the connection closes or fails.
            while let Some(Ok(message)) =
                futures_util::future::poll_fn(|cx| connection.poll_message(cx)).await
            {
                if let AsyncMessage::Notice(notice) = message {
                    let _ = notices.send(notice);
                }
            }
        });
        client.batch_execute("SET statement_timeout = '120s'; SET lock_timeout = '5s'; SET idle_in_transaction_session_timeout = '30s'; SET standard_conforming_strings = on;").await.map_err(error)?;
        self.sessions.write().await.insert(
            profile.id.clone(),
            Arc::new(Session {
                client: Mutex::new(client),
                profile,
                tls,
                active: SyncMutex::new(None),
                snapshots: Mutex::new(VecDeque::new()),
                notices: SyncMutex::new(receiver),
                driver,
            }),
        );
        Ok(())
    }
    pub async fn disconnect(&self, id: &str) -> Result<(), String> {
        if let Some(session) = self.sessions.write().await.remove(id) {
            let token = session
                .active
                .lock()
                .map_err(|_| "Connection is busy.")?
                .as_ref()
                .map(|active| {
                    active.canceled.store(true, Ordering::SeqCst);
                    active.token.clone()
                });
            if let Some(token) = token {
                let _ = token.cancel_query(session.tls.clone()).await;
            }
        }
        Ok(())
    }
    pub async fn cancel(&self, id: &str, operation: &str) -> Result<(), String> {
        let session = self.session(id).await?;
        let token = session
            .active
            .lock()
            .map_err(|_| "Connection is busy.")?
            .as_ref()
            .filter(|active| active.id == operation)
            .map(|active| {
                active.canceled.store(true, Ordering::SeqCst);
                active.token.clone()
            });
        if let Some(token) = token {
            token
                .cancel_query(session.tls.clone())
                .await
                .map_err(error)?;
        }
        Ok(())
    }
    pub async fn tables(&self, id: &str) -> Result<Vec<TableInfo>, String> {
        let session = self.session(id).await?;
        let client = session
            .client
            .try_lock()
            .map_err(|_| "Wait for the running query to finish.")?;
        let rows=client.query("SELECT c.oid,n.nspname,c.relname,c.relkind::text,ARRAY(SELECT a.attname::text FROM pg_catalog.pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum),pg_catalog.pg_table_is_visible(c.oid) FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE c.relkind IN ('r','p','v','m') AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%' AND n.nspname NOT LIKE 'pg_temp%' ORDER BY n.nspname,c.relname LIMIT 10000",&[]).await.map_err(error)?;
        Ok(rows
            .iter()
            .map(|r| TableInfo {
                oid: r.get(0),
                schema: r.get(1),
                name: r.get(2),
                kind: r.get(3),
                columns: r.get(4),
                visible: r.get(5),
            })
            .collect())
    }
    pub async fn details(&self, id: &str, oid: u32) -> Result<TableDetails, String> {
        let session = self.session(id).await?;
        let client = session
            .client
            .try_lock()
            .map_err(|_| "Wait for the running query to finish.")?;
        let rows=client.query("SELECT a.attname,format_type(a.atttypid,a.atttypmod),NOT a.attnotnull,pg_get_expr(d.adbin,d.adrelid),EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid=a.attrelid AND i.indisprimary AND a.attnum=ANY(i.indkey)) FROM pg_attribute a LEFT JOIN pg_attrdef d ON a.attrelid=d.adrelid AND a.attnum=d.adnum WHERE a.attrelid=$1 AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum",&[&oid]).await.map_err(error)?;
        let indexes=client.query("SELECT c.relname,pg_get_indexdef(i.indexrelid) FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid WHERE i.indrelid=$1 ORDER BY c.relname",&[&oid]).await.map_err(error)?;
        Ok(TableDetails {
            columns: rows
                .iter()
                .map(|r| ColumnInfo {
                    name: r.get(0),
                    data_type: r.get(1),
                    nullable: r.get(2),
                    default_value: r.get(3),
                    primary_key: r.get(4),
                })
                .collect(),
            indexes: indexes
                .iter()
                .map(|r| IndexInfo {
                    name: r.get(0),
                    definition: r.get(1),
                })
                .collect(),
        })
    }
    pub async fn query(&self, id: &str, sql: &str, operation: &str) -> Result<QueryResult, String> {
        edits::parse_statement(sql)?;
        let script = self.script(id, sql, operation).await?;
        if let Some(error) = script.error {
            return Err(error);
        }
        script.result.ok_or_else(|| "No result returned.".into())
    }
    pub async fn script(
        &self,
        id: &str,
        sql: &str,
        operation: &str,
    ) -> Result<ScriptResult, String> {
        self.script_with_access(id, sql, operation, true).await
    }

    pub async fn script_with_access(
        &self,
        id: &str,
        sql: &str,
        operation: &str,
        allow_writes: bool,
    ) -> Result<ScriptResult, String> {
        let statements = edits::parse_script(sql)?;
        if !allow_writes
            && statements
                .iter()
                .any(|(_, stmt)| crate::run_plan::needs_write_access(stmt))
        {
            return Err("Review the SQL before running changes. No statements ran.".into());
        }
        let session = self.session(id).await?;
        let mut client = session
            .client
            .try_lock()
            .map_err(|_| "A query is already running on this connection.")?;
        let token = client.cancel_token();
        let canceled = Arc::new(AtomicBool::new(false));
        *session.active.lock().map_err(|_| "Connection is busy.")? = Some(Operation {
            id: operation.into(),
            token: token.clone(),
            canceled: canceled.clone(),
        });
        let _guard = ActiveGuard(&session.active);
        session.snapshots.lock().await.clear();
        // Messages left over from edits, schema queries, or a failed run must
        // not be attributed to this script's statements.
        session.messages();
        let mut script = ScriptResult {
            total_statements: statements.len(),
            statements: Vec::new(),
            result: None,
            refresh_sql: None,
            error: None,
        };
        let mut index = 0;
        while index < statements.len() {
            let explicit = matches!(
                statements[index].1.ast(),
                Some(Statement::StartTransaction { .. })
            );
            // parse_script has already checked that blocks are complete and not
            // nested. Each block shares a transaction; other statements get one
            // transaction each, preserving the existing autocommit behavior.
            let end = if explicit {
                (index + 1..statements.len())
                    .find(|&i| {
                        matches!(
                            statements[i].1.ast(),
                            Some(Statement::Commit { .. } | Statement::Rollback { .. })
                        )
                    })
                    .expect("validated transaction block")
            } else {
                index
            };
            let outcome_start = script.statements.len();
            let mut number = index + 1;
            let mut limited = false;
            let execution = async {
                if canceled.load(Ordering::SeqCst) {
                    return Err("Query canceled.".into());
                }
                let start = Instant::now();
                let tx = start_transaction(&mut client, session.profile.read_only || !allow_writes, &statements[index].1).await?;
                let explicit_read_only = matches!(statements[index].1.ast(), Some(Statement::StartTransaction { modes, .. })
                    if modes.contains(&TransactionMode::AccessMode(TransactionAccessMode::ReadOnly)));
                if explicit {
                    script.statements.push(statement_outcome(
                        number,
                        &statements[index].1,
                        None,
                        start.elapsed().as_millis(),
                        session.messages(),
                    ));
                }
                let body = if explicit {
                    index + 1..end
                } else {
                    index..end + 1
                };
                let run = async {
                    let mut has_local_settings = false;
                    for i in body {
                        number = i + 1;
                        if canceled.load(Ordering::SeqCst) {
                            return Err("Query canceled.".to_owned());
                        }
                        let (source, ast) = &statements[i];
                        has_local_settings |= matches!(ast.ast(), Some(Statement::Set(_)));
                        let result =
                            Self::execute_statement(&session, &tx, source, ast, &token, explicit_read_only || has_local_settings).await?;
                        // The driver forwards a notice before it routes the
                        // statement's completion, so everything received by now
                        // was raised by this statement or by the preceding BEGIN.
                        script.statements.push(statement_outcome(
                            number,
                            ast,
                            Some(&result),
                            result.elapsed_ms,
                            session.messages(),
                        ));
                        // COMMIT must preserve the final data result. Refresh may
                        // rerun that query, but never the preceding transaction.
                        script.refresh_sql = (!has_local_settings && edits::can_refresh(ast) && !crate::run_plan::needs_write_access(ast)).then(|| (*source).to_owned());
                        limited = result.truncated;
                        script.result = Some(result);
                        if limited {
                            return Err("The result limit was reached.".into());
                        }
                    }
                    number = end + 1;
                    if canceled.load(Ordering::SeqCst) {
                        return Err("Query canceled.".into());
                    }
                    Ok(())
                }
                .await;
                if let Err(message) = run {
                    let rolled_back = tx.rollback().await;
                    // A failed statement has no outcome to carry its messages.
                    session.messages();
                    return match rolled_back {
                        Ok(()) => Err(format!(
                            "{message} The current transaction was rolled back."
                        )),
                        Err(err) => Err(format!(
                            "{message} Could not confirm rollback: {}",
                            error(err)
                        )),
                    };
                }
                let start = Instant::now();
                if explicit && matches!(statements[end].1.ast(), Some(Statement::Rollback { .. })) {
                    tx.rollback().await.map_err(error)?;
                    script.result = None;
                    script.refresh_sql = None;
                    session.snapshots.lock().await.clear();
                    script.statements.push(statement_outcome(
                        number,
                        &statements[end].1,
                        None,
                        start.elapsed().as_millis(),
                        session.messages(),
                    ));
                } else {
                    // A deferred constraint may fail at COMMIT. Do not report
                    // any statement in the block as committed until it succeeds.
                    tx.commit().await.map_err(error)?;
                    let messages = session.messages();
                    if explicit {
                        script.statements.push(statement_outcome(
                            number,
                            &statements[end].1,
                            None,
                            start.elapsed().as_millis(),
                            messages,
                        ));
                    } else if let Some(outcome) = script.statements.last_mut() {
                        // Deferred triggers raise while committing. Without a
                        // COMMIT of its own, the single statement owns them.
                        outcome.messages.extend(messages);
                    }
                    for outcome in &mut script.statements[outcome_start..] {
                        outcome.committed = true;
                    }
                }
                Ok::<_, String>(())
            }
            .await;
            if let Err(message) = execution {
                session.snapshots.lock().await.clear();
                // A failed BEGIN, COMMIT, or ROLLBACK leaves no outcome either.
                session.messages();
                if limited {
                    // These rows can describe writes that have just rolled back.
                    // Keep the truncated display, but never allow edits from it.
                    if let Some(result) = &mut script.result {
                        for column in &mut result.columns {
                            column.editable = false;
                        }
                        result.read_only_reason =
                            Some("Results from a rolled-back transaction are read-only.".into());
                    }
                } else {
                    script.result = None;
                }
                if explicit || !limited {
                    script.refresh_sql = None;
                }
                // A standalone truncated SELECT historically returns its partial
                // grid without an error. A transaction block must explain that
                // earlier writes in the block have also been rolled back.
                if explicit || !limited || number < script.total_statements {
                    script.error = Some(format!("Statement {number} of {} failed: {message} Remaining statements were not run. Earlier committed transactions remain committed.", script.total_statements));
                }
                break;
            }
            index = end + 1;
        }
        Ok(script)
    }
    async fn execute_statement(
        session: &Session,
        tx: &Transaction<'_>,
        sql: &str,
        ast: &ParsedStatement,
        token: &CancelToken,
        restricted_result: bool,
    ) -> Result<QueryResult, String> {
        let is_select = matches!(ast.ast(), Some(Statement::Query(_)));
        let start = Instant::now();
        let prepared = tx.prepare(sql).await.map_err(error)?;
        let mut columns: Vec<_> = prepared
            .columns()
            .iter()
            .map(|c| ResultColumn {
                name: c.name().into(),
                data_type: c.type_().name().into(),
                editable: false,
                primary_key: false,
            })
            .collect();
        let (mut target, mut reason) = if session.profile.read_only {
            (None, Some("This connection is in read-only mode.".into()))
        } else if restricted_result {
            (None, Some("Results from READ ONLY or SET LOCAL blocks cannot be edited outside the transaction.".into()))
        } else if matches!(ast.ast(), Some(Statement::Query(q)) if !q.locks.is_empty()) {
            (
                None,
                Some(
                    "A locking query cannot be refreshed or edited after its transaction ends."
                        .into(),
                ),
            )
        } else if !edits::is_plain_select(ast) {
            (None,Some("Only direct columns from a single table can be edited. Joins, expressions, aggregates and CTEs are read-only.".into()))
        } else {
            match target_for(tx, prepared.columns()).await {
                Ok(target) => (Some(target), None),
                Err(why) => (None, Some(why)),
            }
        };
        let mut rows = Vec::new();
        let mut affected_rows = 0;
        let mut bytes = 0;
        let mut truncated = false;
        {
            let stream = tx.client().simple_query_raw(sql).await.map_err(error)?;
            pin_mut!(stream);
            loop {
                match stream.try_next().await {
                    Ok(Some(SimpleQueryMessage::Row(row))) => {
                        if truncated {
                            continue;
                        }
                        let values: Vec<Option<String>> = (0..row.len())
                            .map(|i| row.get(i).map(str::to_owned))
                            .collect();
                        let size: usize = values.iter().flatten().map(String::len).sum();
                        if rows.len() >= MAX_ROWS || bytes + size > MAX_BYTES {
                            truncated = true;
                            token
                                .cancel_query(session.tls.clone())
                                .await
                                .map_err(error)?;
                        } else {
                            bytes += size;
                            rows.push(values);
                        }
                    }
                    Ok(Some(SimpleQueryMessage::CommandComplete(count))) => affected_rows = count,
                    Ok(Some(_)) => {}
                    Ok(None) => break,
                    Err(err) if truncated && err.code().is_some_and(|c| c.code() == "57014") => {
                        break
                    }
                    Err(err) => return Err(error(err)),
                }
            }
        }
        if truncated && !is_select {
            return Err("The result exceeded the display limit.".into());
        }
        if let Some(ref candidate) = target {
            let keys: Vec<_> = candidate
                .columns
                .iter()
                .enumerate()
                .filter_map(|(i, c)| c.key.then_some(i))
                .collect();
            let mut seen = HashSet::new();
            if rows
                .iter()
                .any(|row| !seen.insert(keys.iter().map(|&i| row[i].clone()).collect::<Vec<_>>()))
            {
                target = None;
                reason =
                    Some("Duplicate primary keys in the result make editing ambiguous.".into());
            }
        }
        if let Some(ref candidate) = target {
            for (column, source) in columns.iter_mut().zip(&candidate.columns) {
                column.editable = source.editable;
                column.primary_key = source.key;
            }
        }
        let result = QueryResult {
            id: uuid::Uuid::new_v4().to_string(),
            columns,
            rows,
            affected_rows,
            elapsed_ms: start.elapsed().as_millis(),
            truncated,
            read_only_reason: reason,
            table: target.as_ref().map(edits::qualified),
        };
        let mut snapshots = session.snapshots.lock().await;
        // Other tabs retain display-only copies after this snapshot is replaced.
        snapshots.clear();
        snapshots.push_back(Snapshot {
            result: result.clone(),
            target,
        });
        Ok(result)
    }
    async fn snapshot(&self, session: &Session, result_id: &str) -> Result<Snapshot, String> {
        session
            .snapshots
            .lock()
            .await
            .iter()
            .find(|s| s.result.id == result_id)
            .cloned()
            .ok_or("This result has expired. Run the query again before editing.".into())
    }
    pub async fn preview(
        &self,
        id: &str,
        result_id: &str,
        changes: &[CellEdit],
    ) -> Result<Vec<PlannedUpdate>, String> {
        let session = self.session(id).await?;
        let snapshot = self.snapshot(&session, result_id).await?;
        edits::plan(&snapshot, changes)
    }
    pub async fn apply(
        &self,
        id: &str,
        result_id: &str,
        changes: &[CellEdit],
    ) -> Result<usize, String> {
        let session = self.session(id).await?;
        if session.profile.read_only {
            return Err("This connection is read-only.".into());
        }
        let mut client = session
            .client
            .try_lock()
            .map_err(|_| "Wait for the running query to finish.")?;
        let snapshot = self.snapshot(&session, result_id).await?;
        let updates = edits::plan(&snapshot, changes)?;
        let target = snapshot
            .target
            .as_ref()
            .ok_or("This result is read-only.")?;
        let tx = client.transaction().await.map_err(error)?;
        tx.batch_execute("SET LOCAL statement_timeout = '15s'; SET LOCAL lock_timeout = '5s';")
            .await
            .map_err(error)?;
        tx.batch_execute(&format!(
            "LOCK TABLE ONLY {} IN ROW EXCLUSIVE MODE",
            edits::qualified(target)
        ))
        .await
        .map_err(error)?;
        let current=tx.query_opt("SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND c.relname=$2",&[&target.schema,&target.table]).await.map_err(error)?.ok_or("The source table no longer exists.")?;
        if current.get::<_, u32>(0) != target.oid {
            return Err("The table was replaced. Run the query again.".into());
        }
        for column in &target.columns {
            let valid=tx.query_opt("SELECT attname,atttypid,attgenerated::text,EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid=a.attrelid AND i.indisprimary AND a.attnum=ANY(i.indkey)) FROM pg_attribute a WHERE attrelid=$1 AND attnum=$2 AND NOT attisdropped",&[&target.oid,&column.attribute]).await.map_err(error)?.ok_or("The table structure changed. Run the query again.")?;
            if valid.get::<_, String>(0) != column.name
                || valid.get::<_, u32>(1) != column.type_oid
                || valid.get::<_, bool>(3) != column.key
                || (column.editable && !valid.get::<_, String>(2).is_empty())
            {
                return Err("The table structure changed. Run the query again.".into());
            }
        }
        for update in &updates {
            let params: Vec<TextParameter> = update
                .parameters
                .iter()
                .cloned()
                .map(TextParameter)
                .collect();
            let refs: Vec<&(dyn ToSql + Sync)> =
                params.iter().map(|p| p as &(dyn ToSql + Sync)).collect();
            let count = tx
                .execute(update.sql.as_str(), &refs)
                .await
                .map_err(error)?;
            if count != 1 {
                tx.rollback().await.map_err(error)?;
                return Err(format!("Row {} changed, was deleted, or could not be updated. All pending updates were rolled back. Discard edits and refresh before trying again.",update.row+1));
            }
        }
        tx.commit().await.map_err(error)?;
        session.snapshots.lock().await.clear();
        // Trigger notices raised by edits are not shown; drop them here so the
        // next script does not inherit them.
        session.messages();
        Ok(updates.len())
    }
}

async fn target_for(
    tx: &Transaction<'_>,
    columns: &[tokio_postgres::Column],
) -> Result<Target, String> {
    let oid = columns
        .first()
        .and_then(|c| c.table_oid())
        .ok_or("The result does not identify a source table.")?;
    if columns
        .iter()
        .any(|c| c.table_oid() != Some(oid) || c.column_id().is_none())
    {
        return Err("Some columns are expressions or come from different tables.".into());
    }
    let relation = tx
        .query_one(
            "SELECT n.nspname, c.relname, c.relkind::text,
                EXISTS(SELECT 1 FROM pg_inherits WHERE inhrelid=c.oid OR inhparent=c.oid),
                pg_catalog.current_setting('default_transaction_read_only')::bool
           FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.oid=$1",
            &[&oid],
        )
        .await
        .map_err(error)?;
    if relation.get::<_, bool>(4) {
        return Err("PostgreSQL defaults to read-only transactions for this connection.".into());
    }
    if relation.get::<_, String>(2) != "r" || relation.get::<_, bool>(3) {
        return Err(
            "Views and inherited or partitioned tables are read-only in this version.".into(),
        );
    }
    let attrs = tx.query(
        "SELECT a.attnum, a.attname, a.atttypid, a.attgenerated::text, a.attidentity::text,
                EXISTS(SELECT 1 FROM pg_index i WHERE i.indrelid=a.attrelid AND i.indisprimary AND a.attnum=ANY(i.indkey)),
                pg_catalog.has_column_privilege(a.attrelid, a.attnum, 'UPDATE')
           FROM pg_attribute a WHERE a.attrelid=$1 AND a.attnum>0 AND NOT a.attisdropped",
        &[&oid],
    ).await.map_err(error)?;
    let keys: Vec<i16> = attrs
        .iter()
        .filter(|r| r.get::<_, bool>(5))
        .map(|r| r.get(0))
        .collect();
    if keys.is_empty() {
        return Err("This table has no primary key. Its results are read-only.".into());
    }
    let projected: HashSet<i16> = columns.iter().filter_map(|c| c.column_id()).collect();
    if projected.len() != columns.len() {
        return Err("The same source column appears more than once.".into());
    }
    if keys.iter().any(|key| !projected.contains(key)) {
        return Err("Include every primary key column in SELECT to enable cell editing.".into());
    }
    let mut sources = Vec::new();
    for column in columns {
        let attr = attrs
            .iter()
            .find(|r| Some(r.get::<_, i16>(0)) == column.column_id())
            .ok_or("The source column could not be identified.")?;
        let key = attr.get::<_, bool>(5);
        sources.push(SourceColumn {
            name: attr.get(1),
            attribute: attr.get(0),
            type_oid: attr.get(2),
            key,
            editable: !key
                && attr.get::<_, bool>(6)
                && attr.get::<_, String>(3).is_empty()
                && attr.get::<_, String>(4).is_empty(),
        });
    }
    if !sources.iter().any(|column| column.editable) {
        return Err("No editable columns. Select a non-key column with UPDATE permission.".into());
    }
    Ok(Target {
        oid,
        schema: relation.get(0),
        table: relation.get(1),
        columns: sources,
    })
}
