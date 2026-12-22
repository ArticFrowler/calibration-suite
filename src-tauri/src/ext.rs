//! Connections to other databases (a GAGEtrak database, a company SQL database…): SQL Server,
//! PostgreSQL, MySQL/MariaDB and SQLite files.
//!
//! This side only moves rows: it lists tables and columns, reads rows as JSON, and writes rows
//! back by key (update, or insert when missing) in one transaction. Which columns mean what, what
//! to bring in and what to send out is decided by the screens' mapping (see src/utils/sync.ts),
//! so every change to Calibration Suite's own data still goes through its rules and audit trail.
//!
//! Table and column names are only ever taken from the database's own catalog (never typed SQL),
//! and values always travel as parameters.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::HashMap;
use std::fmt::Write as _;

#[derive(Debug)]
pub struct ExtError(pub String);
impl std::fmt::Display for ExtError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}
impl Serialize for ExtError {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&self.0)
    }
}
macro_rules! from_err {
    ($t:ty, $what:literal) => {
        impl From<$t> for ExtError {
            fn from(e: $t) -> Self {
                ExtError(format!("{}: {e}", $what))
            }
        }
    };
}
from_err!(tiberius::error::Error, "SQL Server");
from_err!(sqlx::Error, "Database");
from_err!(rusqlite::Error, "SQLite");
from_err!(std::io::Error, "Network");
pub type ExtResult<T> = Result<T, ExtError>;
fn err<T>(m: impl Into<String>) -> ExtResult<T> {
    Err(ExtError(m.into()))
}

/// How to reach the other database. The password is never part of this: it comes from the
/// system keyring by the connection's ID (or, only while testing a new one, typed in).
#[derive(Debug, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct ConnSpec {
    /// sqlserver | postgres | mysql | sqlite
    pub kind: String,
    pub host: Option<String>,
    pub port: Option<u16>,
    /// SQL Server named instance (e.g. SQLEXPRESS); found through the SQL Browser service.
    pub instance: Option<String>,
    pub database: Option<String>,
    pub user: Option<String>,
    /// SQLite: the database file.
    pub file: Option<String>,
    /// Require an encrypted connection.
    pub encrypt: Option<bool>,
    /// Accept the server's certificate without checking it (self-signed servers on a LAN).
    pub trust_cert: Option<bool>,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ColumnInfo {
    pub name: String,
    pub data_type: String,
    pub nullable: bool,
    pub key: bool,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TableInfo {
    pub schema: String,
    pub name: String,
    /// table | view
    pub kind: String,
    pub columns: Vec<ColumnInfo>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RowsResult {
    pub columns: Vec<String>,
    pub rows: Vec<Map<String, Value>>,
    /// More rows than the limit were there.
    pub truncated: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WriteRequest {
    pub schema: Option<String>,
    pub table: String,
    /// Columns that find the row to update (e.g. the gauge ID).
    pub key_columns: Vec<String>,
    pub rows: Vec<Map<String, Value>>,
    /// Add rows whose key isn't there yet (otherwise they're skipped).
    pub insert_missing: bool,
    /// Check everything and report what would happen, then roll back.
    #[serde(default)]
    pub dry_run: bool,
}

#[derive(Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct WriteResult {
    pub updated: u64,
    pub inserted: u64,
    pub skipped: u64,
    pub dry_run: bool,
}

// ---------------------------------------------------------------------------------------------
// Connecting
// ---------------------------------------------------------------------------------------------

type Mssql = tiberius::Client<tokio_util::compat::Compat<tokio::net::TcpStream>>;

pub enum Client {
    Mssql(Box<Mssql>),
    Pg(sqlx::PgConnection),
    My(sqlx::MySqlConnection),
    Lite(rusqlite::Connection),
}

fn need(v: &Option<String>, what: &str) -> ExtResult<String> {
    match v.as_ref().map(|s| s.trim()).filter(|s| !s.is_empty()) {
        Some(s) => Ok(s.to_string()),
        None => err(format!("Enter the {what}.")),
    }
}

pub async fn connect(spec: &ConnSpec, password: Option<String>) -> ExtResult<Client> {
    let pw = password.unwrap_or_default();
    let timeout = std::time::Duration::from_secs(15);
    let go = async {
        match spec.kind.as_str() {
            "sqlserver" => {
                use tiberius::{AuthMethod, Config, EncryptionLevel, SqlBrowser};
                use tokio_util::compat::TokioAsyncWriteCompatExt;
                let mut c = Config::new();
                c.host(need(&spec.host, "server name")?);
                if let Some(p) = spec.port {
                    c.port(p);
                }
                if let Some(i) = spec.instance.as_ref().filter(|s| !s.trim().is_empty()) {
                    c.instance_name(i.trim());
                }
                if let Some(d) = spec.database.as_ref().filter(|s| !s.trim().is_empty()) {
                    c.database(d.trim());
                }
                c.authentication(AuthMethod::sql_server(need(&spec.user, "user name")?, pw));
                c.encryption(if spec.encrypt.unwrap_or(false) { EncryptionLevel::Required } else { EncryptionLevel::Off });
                if spec.trust_cert.unwrap_or(false) {
                    c.trust_cert();
                }
                c.application_name("Calibration Suite");
                let tcp = tokio::net::TcpStream::connect_named(&c).await?;
                tcp.set_nodelay(true)?;
                let client = tiberius::Client::connect(c, tcp.compat_write()).await?;
                Ok(Client::Mssql(Box::new(client)))
            }
            "postgres" => {
                use sqlx::postgres::{PgConnectOptions, PgSslMode};
                use sqlx::Connection;
                let mut o = PgConnectOptions::new()
                    .host(&need(&spec.host, "server name")?)
                    .port(spec.port.unwrap_or(5432))
                    .username(&need(&spec.user, "user name")?)
                    .password(&pw)
                    .application_name("Calibration Suite")
                    .ssl_mode(if spec.encrypt.unwrap_or(false) { PgSslMode::Require } else { PgSslMode::Prefer });
                if let Some(d) = spec.database.as_ref().filter(|s| !s.trim().is_empty()) {
                    o = o.database(d.trim());
                }
                Ok(Client::Pg(sqlx::PgConnection::connect_with(&o).await?))
            }
            "mysql" => {
                use sqlx::mysql::{MySqlConnectOptions, MySqlSslMode};
                use sqlx::Connection;
                let mut o = MySqlConnectOptions::new()
                    .host(&need(&spec.host, "server name")?)
                    .port(spec.port.unwrap_or(3306))
                    .username(&need(&spec.user, "user name")?)
                    .password(&pw)
                    .ssl_mode(if spec.encrypt.unwrap_or(false) { MySqlSslMode::Required } else { MySqlSslMode::Preferred });
                if let Some(d) = spec.database.as_ref().filter(|s| !s.trim().is_empty()) {
                    o = o.database(d.trim());
                }
                Ok(Client::My(sqlx::MySqlConnection::connect_with(&o).await?))
            }
            "sqlite" => {
                let f = need(&spec.file, "database file")?;
                if !std::path::Path::new(&f).is_file() {
                    return err(format!("{f} isn't there."));
                }
                let c = rusqlite::Connection::open_with_flags(&f, rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE)?;
                c.busy_timeout(std::time::Duration::from_secs(5))?;
                Ok(Client::Lite(c))
            }
            other => err(format!("Unknown database type \"{other}\".")),
        }
    };
    match tokio::time::timeout(timeout, go).await {
        Ok(r) => r,
        Err(_) => err("No answer from the server within 15 seconds: check the name, port and that it accepts network connections."),
    }
}

// ---------------------------------------------------------------------------------------------
// Running SQL: everything below goes through rows() and exec()
// ---------------------------------------------------------------------------------------------

/// A parameter: always sent as text (or NULL) and converted by the database to the column's type.
pub type Param = Option<String>;

fn ph(c: &Client, n: usize) -> String {
    match c {
        Client::Mssql(_) => format!("@P{n}"),
        Client::Pg(_) => format!("${n}"),
        Client::My(_) => "?".into(),
        Client::Lite(_) => format!("?{n}"),
    }
}

/// Quotes a name for this database. Names come from the catalog, but quote anyway.
fn q(c: &Client, name: &str) -> String {
    match c {
        Client::Mssql(_) => format!("[{}]", name.replace(']', "]]")),
        Client::My(_) => format!("`{}`", name.replace('`', "``")),
        _ => format!("\"{}\"", name.replace('"', "\"\"")),
    }
}

fn table_ref(c: &Client, schema: Option<&str>, table: &str) -> String {
    match schema.filter(|s| !s.is_empty()) {
        Some(s) if !matches!(c, Client::Lite(_)) => format!("{}.{}", q(c, s), q(c, table)),
        _ => q(c, table),
    }
}

pub async fn rows(c: &mut Client, sql: &str, params: &[Param]) -> ExtResult<(Vec<String>, Vec<Vec<Value>>)> {
    match c {
        Client::Mssql(m) => {
            let mut query = tiberius::Query::new(sql);
            for p in params {
                query.bind(p.clone());
            }
            let stream = query.query(m).await?;
            let rs = stream.into_first_result().await?;
            let cols = rs.first().map(|r| r.columns().iter().map(|c| c.name().to_string()).collect()).unwrap_or_default();
            let out = rs.into_iter().map(|r| r.into_iter().map(|d| mssql_value(&d)).collect()).collect();
            Ok((cols, out))
        }
        Client::Pg(p) => {
            use sqlx::{Column, Row};
            let mut query = sqlx::query(sql);
            for v in params {
                query = query.bind(v.clone());
            }
            let rs = query.fetch_all(&mut *p).await?;
            let cols = rs.first().map(|r| r.columns().iter().map(|c| c.name().to_string()).collect()).unwrap_or_default();
            let out = rs.iter().map(|r| (0..r.len()).map(|i| pg_value(r, i)).collect()).collect();
            Ok((cols, out))
        }
        Client::My(p) => {
            use sqlx::{Column, Row};
            let mut query = sqlx::query(sql);
            for v in params {
                query = query.bind(v.clone());
            }
            let rs = query.fetch_all(&mut *p).await?;
            let cols = rs.first().map(|r| r.columns().iter().map(|c| c.name().to_string()).collect()).unwrap_or_default();
            let out = rs.iter().map(|r| (0..r.len()).map(|i| my_value(r, i)).collect()).collect();
            Ok((cols, out))
        }
        Client::Lite(l) => {
            let mut st = l.prepare(sql)?;
            let cols: Vec<String> = st.column_names().iter().map(|s| s.to_string()).collect();
            let n = cols.len();
            let mut out = Vec::new();
            let mut rs = st.query(rusqlite::params_from_iter(params.iter()))?;
            while let Some(r) = rs.next()? {
                let mut row = Vec::with_capacity(n);
                for i in 0..n {
                    row.push(match r.get_ref(i)? {
                        rusqlite::types::ValueRef::Null => Value::Null,
                        rusqlite::types::ValueRef::Integer(v) => Value::from(v),
                        rusqlite::types::ValueRef::Real(v) => serde_json::Number::from_f64(v).map(Value::Number).unwrap_or(Value::Null),
                        rusqlite::types::ValueRef::Text(t) => Value::String(String::from_utf8_lossy(t).into_owned()),
                        rusqlite::types::ValueRef::Blob(_) => Value::Null,
                    });
                }
                out.push(row);
            }
            Ok((cols, out))
        }
    }
}

pub async fn exec(c: &mut Client, sql: &str, params: &[Param]) -> ExtResult<u64> {
    match c {
        Client::Mssql(m) => {
            let mut query = tiberius::Query::new(sql);
            for p in params {
                query.bind(p.clone());
            }
            Ok(query.execute(m).await?.total())
        }
        Client::Pg(p) => {
            let mut query = sqlx::query(sql);
            for v in params {
                query = query.bind(v.clone());
            }
            Ok(query.execute(&mut *p).await?.rows_affected())
        }
        Client::My(p) => {
            let mut query = sqlx::query(sql);
            for v in params {
                query = query.bind(v.clone());
            }
            Ok(query.execute(&mut *p).await?.rows_affected())
        }
        Client::Lite(l) => Ok(l.execute(sql, rusqlite::params_from_iter(params.iter()))? as u64),
    }
}

async fn batch(c: &mut Client, sql: &str) -> ExtResult<()> {
    match c {
        Client::Mssql(m) => {
            m.simple_query(sql).await?.into_results().await?;
        }
        Client::Pg(p) => {
            sqlx::raw_sql(sql).execute(&mut *p).await?;
        }
        Client::My(p) => {
            sqlx::raw_sql(sql).execute(&mut *p).await?;
        }
        Client::Lite(l) => l.execute_batch(sql)?,
    }
    Ok(())
}

fn num(v: f64) -> Value {
    serde_json::Number::from_f64(v).map(Value::Number).unwrap_or(Value::Null)
}
fn opt<T>(v: Option<T>, f: impl FnOnce(T) -> Value) -> Value {
    v.map(f).unwrap_or(Value::Null)
}
fn decimal(d: rust_decimal::Decimal) -> Value {
    use rust_decimal::prelude::ToPrimitive;
    // Keep exact text when a float can't hold it.
    match d.to_f64() {
        Some(f) if f.to_string() == d.normalize().to_string() => num(f),
        _ => Value::String(d.normalize().to_string()),
    }
}

fn mssql_value(d: &tiberius::ColumnData<'static>) -> Value {
    use tiberius::{ColumnData as D, FromSql};
    match d {
        D::U8(v) => opt(*v, Value::from),
        D::I16(v) => opt(*v, Value::from),
        D::I32(v) => opt(*v, Value::from),
        D::I64(v) => opt(*v, Value::from),
        D::F32(v) => opt(*v, |f| num(f as f64)),
        D::F64(v) => opt(*v, num),
        D::Bit(v) => opt(*v, Value::from),
        D::String(v) => opt(v.as_ref(), |s| Value::String(s.to_string())),
        D::Guid(v) => opt(*v, |g| Value::String(g.to_string())),
        D::Numeric(v) => opt(*v, |n| {
            let text = n.to_string();
            text.parse::<f64>().ok().filter(|f| f.to_string() == text.trim_end_matches('0').trim_end_matches('.')).map(num).unwrap_or(Value::String(text))
        }),
        D::Xml(v) => opt(v.as_ref(), |x| Value::String(x.to_string())),
        D::Binary(_) => Value::Null,
        D::Date(_) => opt(chrono::NaiveDate::from_sql(d).ok().flatten(), |x| Value::String(x.format("%Y-%m-%d").to_string())),
        D::Time(_) => opt(chrono::NaiveTime::from_sql(d).ok().flatten(), |x| Value::String(x.format("%H:%M:%S").to_string())),
        D::DateTimeOffset(_) => opt(chrono::DateTime::<chrono::FixedOffset>::from_sql(d).ok().flatten(), |x| Value::String(x.format("%Y-%m-%d %H:%M:%S").to_string())),
        D::DateTime(_) | D::SmallDateTime(_) | D::DateTime2(_) => {
            opt(chrono::NaiveDateTime::from_sql(d).ok().flatten(), |x| Value::String(x.format("%Y-%m-%d %H:%M:%S").to_string()))
        }
    }
}

/// Tries the likely Rust types for a column in turn.
macro_rules! try_types {
    ($row:expr, $i:expr, $( $t:ty => $f:expr ),+ $(,)?) => {{
        $(
            if let Ok(v) = $row.try_get::<Option<$t>, _>($i) {
                return v.map($f).unwrap_or(Value::Null);
            }
        )+
        Value::Null
    }};
}

fn pg_value(r: &sqlx::postgres::PgRow, i: usize) -> Value {
    use sqlx::{Column, Row, TypeInfo};
    let t = r.column(i).type_info().name().to_uppercase();
    match t.as_str() {
        "BOOL" => try_types!(r, i, bool => Value::from),
        "INT2" => try_types!(r, i, i16 => Value::from),
        "INT4" => try_types!(r, i, i32 => Value::from),
        "INT8" => try_types!(r, i, i64 => Value::from),
        "FLOAT4" => try_types!(r, i, f32 => |f: f32| num(f as f64)),
        "FLOAT8" => try_types!(r, i, f64 => num),
        "NUMERIC" => try_types!(r, i, rust_decimal::Decimal => decimal),
        "DATE" => try_types!(r, i, chrono::NaiveDate => |x: chrono::NaiveDate| Value::String(x.format("%Y-%m-%d").to_string())),
        "TIMESTAMP" => try_types!(r, i, chrono::NaiveDateTime => |x: chrono::NaiveDateTime| Value::String(x.format("%Y-%m-%d %H:%M:%S").to_string())),
        "TIMESTAMPTZ" => try_types!(r, i, chrono::DateTime<chrono::Utc> => |x: chrono::DateTime<chrono::Utc>| Value::String(x.with_timezone(&chrono::Local).format("%Y-%m-%d %H:%M:%S").to_string())),
        "TIME" => try_types!(r, i, chrono::NaiveTime => |x: chrono::NaiveTime| Value::String(x.format("%H:%M:%S").to_string())),
        _ => try_types!(r, i, String => Value::String),
    }
}

fn my_value(r: &sqlx::mysql::MySqlRow, i: usize) -> Value {
    use sqlx::{Column, Row, TypeInfo};
    let t = r.column(i).type_info().name().to_uppercase();
    if t == "BOOLEAN" {
        return try_types!(r, i, bool => Value::from);
    }
    if t.contains("INT") {
        return try_types!(r, i, i64 => Value::from, u64 => Value::from, i32 => Value::from, i8 => Value::from);
    }
    match t.as_str() {
        "FLOAT" => try_types!(r, i, f32 => |f: f32| num(f as f64)),
        "DOUBLE" => try_types!(r, i, f64 => num),
        "DECIMAL" => try_types!(r, i, rust_decimal::Decimal => decimal),
        "DATE" => try_types!(r, i, chrono::NaiveDate => |x: chrono::NaiveDate| Value::String(x.format("%Y-%m-%d").to_string())),
        "DATETIME" | "TIMESTAMP" => try_types!(r, i, chrono::NaiveDateTime => |x: chrono::NaiveDateTime| Value::String(x.format("%Y-%m-%d %H:%M:%S").to_string())),
        "TIME" => try_types!(r, i, chrono::NaiveTime => |x: chrono::NaiveTime| Value::String(x.format("%H:%M:%S").to_string())),
        _ => try_types!(r, i, String => Value::String, Vec<u8> => |b: Vec<u8>| Value::String(String::from_utf8_lossy(&b).into_owned())),
    }
}

// ---------------------------------------------------------------------------------------------
// What the screens ask for
// ---------------------------------------------------------------------------------------------

/// A one-line description of the server, to show a test worked.
pub async fn describe(c: &mut Client) -> ExtResult<String> {
    let sql = match c {
        Client::Mssql(_) => "SELECT CAST(SERVERPROPERTY('ProductVersion') AS nvarchar(64)) + ' ' + CAST(SERVERPROPERTY('Edition') AS nvarchar(128)), DB_NAME()",
        Client::Pg(_) => "SELECT version(), current_database()",
        Client::My(_) => "SELECT VERSION(), DATABASE()",
        Client::Lite(_) => "SELECT 'SQLite ' || sqlite_version(), 'main'",
    };
    let (_, r) = rows(c, sql, &[]).await?;
    let row = r.into_iter().next().unwrap_or_default();
    let text = |v: Option<&Value>| v.and_then(|x| x.as_str()).unwrap_or("").to_string();
    let kind = match c {
        Client::Mssql(_) => "SQL Server",
        Client::Pg(_) => "",
        Client::My(_) => "MySQL/MariaDB",
        Client::Lite(_) => "",
    };
    let version: String = text(row.first()).chars().take(90).collect();
    Ok(format!("{kind} {version} · database {}", text(row.get(1))).trim().to_string())
}

/// Tables and views with their columns (system schemas left out).
pub async fn tables(c: &mut Client) -> ExtResult<Vec<TableInfo>> {
    if let Client::Lite(_) = c {
        let (_, list) = rows(c, "SELECT name, type FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name", &[]).await?;
        let mut out = Vec::new();
        for r in list {
            let name = r[0].as_str().unwrap_or_default().to_string();
            let kind = r[1].as_str().unwrap_or("table").to_string();
            let (_, cols) = rows(c, &format!("PRAGMA table_info({})", q(c, &name)), &[]).await?;
            let columns = cols
                .into_iter()
                .map(|x| ColumnInfo {
                    name: x[1].as_str().unwrap_or_default().into(),
                    data_type: x[2].as_str().unwrap_or_default().to_lowercase(),
                    nullable: x[3].as_i64() == Some(0),
                    key: x[5].as_i64().unwrap_or(0) > 0,
                })
                .collect();
            out.push(TableInfo { schema: String::new(), name, kind, columns });
        }
        return Ok(out);
    }
    let (filter, type_col) = match c {
        Client::Mssql(_) => ("t.TABLE_SCHEMA NOT IN ('sys','INFORMATION_SCHEMA')", "c.DATA_TYPE"),
        Client::Pg(_) => ("t.table_schema NOT IN ('pg_catalog','information_schema')", "c.udt_name"),
        Client::My(_) => ("t.table_schema = DATABASE()", "c.data_type"),
        Client::Lite(_) => unreachable!(),
    };
    // Lower-case aliases work on all three; MySQL wants the CAST to keep the alias types simple.
    let sql = format!(
        "SELECT t.table_schema AS s, t.table_name AS n, t.table_type AS k, c.column_name AS col, {type_col} AS ty, c.is_nullable AS nul
         FROM information_schema.tables t JOIN information_schema.columns c ON c.table_schema = t.table_schema AND c.table_name = t.table_name
         WHERE {filter} ORDER BY t.table_schema, t.table_name, c.ordinal_position"
    );
    let (_, list) = rows(c, &sql, &[]).await?;
    let keys_sql = "SELECT k.table_schema, k.table_name, k.column_name FROM information_schema.table_constraints tc
        JOIN information_schema.key_column_usage k ON k.constraint_name = tc.constraint_name AND k.table_schema = tc.table_schema AND k.table_name = tc.table_name
        WHERE tc.constraint_type = 'PRIMARY KEY'";
    let (_, keys) = rows(c, keys_sql, &[]).await.unwrap_or_default();
    let s = |v: &Value| v.as_str().unwrap_or_default().to_string();
    let key_set: std::collections::HashSet<(String, String, String)> = keys.iter().map(|k| (s(&k[0]), s(&k[1]), s(&k[2]))).collect();
    let mut out: Vec<TableInfo> = Vec::new();
    for r in list {
        let (schema, name, kind) = (s(&r[0]), s(&r[1]), if s(&r[2]).to_uppercase().contains("VIEW") { "view" } else { "table" });
        let col = ColumnInfo {
            key: key_set.contains(&(schema.clone(), name.clone(), s(&r[3]))),
            name: s(&r[3]),
            data_type: s(&r[4]).to_lowercase(),
            nullable: s(&r[5]).eq_ignore_ascii_case("YES"),
        };
        match out.last_mut() {
            Some(t) if t.schema == schema && t.name == name => t.columns.push(col),
            _ => out.push(TableInfo { schema, name, kind: kind.into(), columns: vec![col] }),
        }
    }
    Ok(out)
}

async fn table_info(c: &mut Client, schema: Option<&str>, table: &str) -> ExtResult<TableInfo> {
    let all = tables(c).await?;
    all.into_iter()
        .find(|t| t.name.eq_ignore_ascii_case(table) && (schema.unwrap_or("").is_empty() || t.schema.eq_ignore_ascii_case(schema.unwrap_or(""))))
        .ok_or_else(|| ExtError(format!("There's no table or view called {table}.")))
}

/// Reads rows from one table (all its columns, or the named ones), up to `limit`.
pub async fn read_table(c: &mut Client, schema: Option<&str>, table: &str, columns: Option<&[String]>, limit: usize) -> ExtResult<RowsResult> {
    let info = table_info(c, schema, table).await?;
    let cols: Vec<String> = match columns {
        Some(want) if !want.is_empty() => {
            let mut v = Vec::new();
            for w in want {
                match info.columns.iter().find(|c| c.name.eq_ignore_ascii_case(w)) {
                    Some(col) => v.push(col.name.clone()),
                    None => return err(format!("{table} has no column {w}.")),
                }
            }
            v
        }
        _ => info.columns.iter().map(|c| c.name.clone()).collect(),
    };
    let list = cols.iter().map(|n| q(c, n)).collect::<Vec<_>>().join(", ");
    let from = table_ref(c, Some(&info.schema), &info.name);
    let n = limit + 1;
    let sql = match c {
        Client::Mssql(_) => format!("SELECT TOP ({n}) {list} FROM {from}"),
        _ => format!("SELECT {list} FROM {from} LIMIT {n}"),
    };
    let (_, mut data) = rows(c, &sql, &[]).await?;
    let truncated = data.len() > limit;
    data.truncate(limit);
    Ok(RowsResult { rows: to_maps(&cols, data), columns: cols, truncated })
}

/// Runs a query the user wrote. Only one SELECT (or WITH … SELECT) is allowed, and on PostgreSQL
/// and MySQL it runs in a read-only transaction.
pub async fn run_select(c: &mut Client, sql: &str, limit: usize) -> ExtResult<RowsResult> {
    let t = sql.trim().trim_end_matches(';').trim();
    let lower = t.to_lowercase();
    if !(lower.starts_with("select") || lower.starts_with("with")) || t.contains(';') {
        return err("Only a single SELECT query can be run here.");
    }
    for bad in ["insert ", "update ", "delete ", "drop ", "alter ", "create ", "truncate ", "exec ", "execute ", "merge ", "grant ", " into "] {
        if lower.contains(bad) {
            return err(format!("A query here can only read: \"{}\" isn't allowed.", bad.trim()));
        }
    }
    let read_only = matches!(c, Client::Pg(_) | Client::My(_));
    if read_only {
        batch(c, if matches!(c, Client::Pg(_)) { "BEGIN READ ONLY" } else { "START TRANSACTION READ ONLY" }).await?;
    }
    let res = rows(c, t, &[]).await;
    if read_only {
        let _ = batch(c, "ROLLBACK").await;
    }
    let (cols, mut data) = res?;
    let truncated = data.len() > limit;
    data.truncate(limit);
    Ok(RowsResult { rows: to_maps(&cols, data), columns: cols, truncated })
}

fn to_maps(cols: &[String], data: Vec<Vec<Value>>) -> Vec<Map<String, Value>> {
    data.into_iter().map(|r| cols.iter().cloned().zip(r).collect()).collect()
}

/// A value as the text parameter the database converts to the column's type.
fn param(v: &Value) -> Param {
    match v {
        Value::Null => None,
        Value::Bool(b) => Some(if *b { "1".into() } else { "0".into() }),
        Value::Number(n) => Some(n.to_string()),
        Value::String(s) => Some(s.clone()),
        other => Some(other.to_string()),
    }
}

/// PostgreSQL won't turn text into a date by itself: cast each parameter to its column's type.
fn cast(c: &Client, p: String, col: &ColumnInfo) -> String {
    match c {
        Client::Pg(_) if !col.data_type.is_empty() => format!("CAST({p} AS {})", q(c, &col.data_type)),
        _ => p,
    }
}

/// Writes rows into one table by key, in one transaction: update the row with that key, or insert
/// it when missing (if allowed). A dry run checks it all, then rolls back.
pub async fn write(c: &mut Client, req: &WriteRequest) -> ExtResult<WriteResult> {
    if req.key_columns.is_empty() {
        return err("Pick the column that identifies a row (e.g. the gauge ID).");
    }
    let info = table_info(c, req.schema.as_deref(), &req.table).await?;
    if info.kind == "view" {
        return err(format!("{} is a view: pick a table to write to.", info.name));
    }
    let col_of = |name: &str| -> ExtResult<ColumnInfo> {
        info.columns.iter().find(|c| c.name.eq_ignore_ascii_case(name)).cloned().ok_or_else(|| ExtError(format!("{} has no column {name}.", info.name)))
    };
    let keys: Vec<ColumnInfo> = req.key_columns.iter().map(|k| col_of(k)).collect::<ExtResult<_>>()?;
    let from = table_ref(c, Some(&info.schema), &info.name);
    let mut res = WriteResult { dry_run: req.dry_run, ..Default::default() };
    let begin = match c {
        Client::Mssql(_) => "BEGIN TRANSACTION",
        Client::My(_) => "START TRANSACTION",
        _ => "BEGIN",
    };
    batch(c, begin).await?;
    let outcome: ExtResult<()> = async {
        for (n, row) in req.rows.iter().enumerate() {
            // Map the row's names to the table's real column names, once.
            let mut by_col: Vec<(ColumnInfo, Param)> = Vec::new();
            let lookup: HashMap<String, &Value> = row.iter().map(|(k, v)| (k.to_lowercase(), v)).collect();
            for (k, v) in &lookup {
                let col = col_of(k)?;
                by_col.push((col, param(v)));
            }
            let key_vals: Vec<Param> = keys.iter().map(|k| lookup.get(&k.name.to_lowercase()).and_then(|v| param(v))).collect();
            if key_vals.iter().any(|v| v.as_deref().unwrap_or("").is_empty()) {
                res.skipped += 1;
                continue;
            }
            let sets: Vec<&(ColumnInfo, Param)> = by_col.iter().filter(|(col, _)| !keys.iter().any(|k| k.name == col.name)).collect();
            let affected;
            if !sets.is_empty() {
                let mut sql = format!("UPDATE {from} SET ");
                let mut params: Vec<Param> = Vec::new();
                for (i, (col, v)) in sets.iter().enumerate() {
                    params.push(v.clone());
                    let _ = write!(sql, "{}{} = {}", if i > 0 { ", " } else { "" }, q(c, &col.name), cast(c, ph(c, params.len()), col));
                }
                sql.push_str(" WHERE ");
                for (i, (k, v)) in keys.iter().zip(&key_vals).enumerate() {
                    params.push(v.clone());
                    let _ = write!(sql, "{}{} = {}", if i > 0 { " AND " } else { "" }, q(c, &k.name), cast(c, ph(c, params.len()), k));
                }
                affected = exec(c, &sql, &params).await.map_err(|e| ExtError(format!("Row {}: {e}", n + 1)))?;
            } else {
                // Only key columns given: does the row exist?
                let mut sql = format!("SELECT COUNT(*) FROM {from} WHERE ");
                let mut params = Vec::new();
                for (i, (k, v)) in keys.iter().zip(&key_vals).enumerate() {
                    params.push(v.clone());
                    let _ = write!(sql, "{}{} = {}", if i > 0 { " AND " } else { "" }, q(c, &k.name), cast(c, ph(c, params.len()), k));
                }
                let (_, r) = rows(c, &sql, &params).await?;
                affected = r.first().and_then(|x| x.first()).and_then(|v| v.as_i64().or_else(|| v.as_str().and_then(|s| s.parse().ok()))).unwrap_or(0) as u64;
            }
            if affected > 0 {
                res.updated += 1;
                continue;
            }
            if !req.insert_missing {
                res.skipped += 1;
                continue;
            }
            let names: Vec<String> = by_col.iter().map(|(col, _)| q(c, &col.name)).collect();
            let mut params: Vec<Param> = Vec::new();
            let mut values = Vec::new();
            for (col, v) in &by_col {
                params.push(v.clone());
                values.push(cast(c, ph(c, params.len()), col));
            }
            let sql = format!("INSERT INTO {from} ({}) VALUES ({})", names.join(", "), values.join(", "));
            exec(c, &sql, &params).await.map_err(|e| ExtError(format!("Row {}: {e}", n + 1)))?;
            res.inserted += 1;
        }
        Ok(())
    }
    .await;
    let finish = if outcome.is_ok() && !req.dry_run {
        match c {
            Client::Mssql(_) => "COMMIT TRANSACTION",
            _ => "COMMIT",
        }
    } else {
        match c {
            Client::Mssql(_) => "ROLLBACK TRANSACTION",
            _ => "ROLLBACK",
        }
    };
    let closed = batch(c, finish).await;
    outcome?;
    closed?;
    Ok(res)
}

// ---------------------------------------------------------------------------------------------
// Passwords: the system keyring, or the app's database where there's no keyring
// ---------------------------------------------------------------------------------------------

/// Stores a connection's password. Returns where it went: "keyring" or "database".
pub fn set_password(db: &crate::db::Db, id: &str, pw: &str) -> ExtResult<&'static str> {
    let account = format!("connection:{id}");
    if crate::keychain::set(&account, pw) {
        let _ = db.delete_secret(&account);
        return Ok("keyring");
    }
    db.set_secret(&account, pw).map_err(|e| ExtError(e.to_string()))?;
    Ok("database")
}

pub fn get_password(db: &crate::db::Db, id: &str) -> Option<String> {
    let account = format!("connection:{id}");
    crate::keychain::get(&account).or_else(|| db.get_secret(&account).ok().flatten())
}

pub fn forget_password(db: &crate::db::Db, id: &str) {
    let account = format!("connection:{id}");
    crate::keychain::delete(&account);
    let _ = db.delete_secret(&account);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sqlite_spec(name: &str) -> ConnSpec {
        let p = std::env::temp_dir().join(format!("cs-ext-{}-{name}.db", std::process::id()));
        let _ = std::fs::remove_file(&p);
        let c = rusqlite::Connection::open(&p).unwrap();
        c.execute_batch(
            "CREATE TABLE Gages (GageID TEXT PRIMARY KEY, Description TEXT, NextDue DATE, Interval INTEGER, Price REAL, Active INTEGER);
             INSERT INTO Gages VALUES ('G-1','Micrometer 0-1','2027-01-10',12,95.5,1), ('G-2','Caliper 0-6',NULL,6,NULL,0);
             CREATE VIEW ActiveGages AS SELECT * FROM Gages WHERE Active = 1;",
        )
        .unwrap();
        ConnSpec { kind: "sqlite".into(), file: Some(p.display().to_string()), ..Default::default() }
    }

    #[tokio::test]
    async fn lists_reads_and_writes_sqlite() {
        let spec = sqlite_spec("a");
        let mut c = connect(&spec, None).await.unwrap();
        assert!(describe(&mut c).await.unwrap().starts_with("SQLite"));
        let t = tables(&mut c).await.unwrap();
        assert_eq!(t.iter().map(|x| x.name.as_str()).collect::<Vec<_>>(), ["ActiveGages", "Gages"]);
        let g = t.iter().find(|x| x.name == "Gages").unwrap();
        assert!(g.columns.iter().find(|c| c.name == "GageID").unwrap().key);
        let r = read_table(&mut c, None, "gages", None, 1).await.unwrap();
        assert!(r.truncated);
        assert_eq!(r.rows[0]["Price"], serde_json::json!(95.5));
        let mut row = Map::new();
        row.insert("GageID".into(), "G-2".into());
        row.insert("NextDue".into(), "2027-03-01".into());
        let mut new_row = Map::new();
        new_row.insert("GageID".into(), "G-3".into());
        new_row.insert("Description".into(), "Pin set".into());
        let mut no_key = Map::new();
        no_key.insert("Description".into(), "no id".into());
        let req = WriteRequest { schema: None, table: "Gages".into(), key_columns: vec!["GageID".into()], rows: vec![row, new_row, no_key], insert_missing: true, dry_run: true };
        let dry = write(&mut c, &req).await.unwrap();
        assert_eq!((dry.updated, dry.inserted, dry.skipped), (1, 1, 1));
        assert_eq!(read_table(&mut c, None, "Gages", None, 10).await.unwrap().rows.len(), 2, "dry run rolled back");
        let req = WriteRequest { dry_run: false, ..req };
        write(&mut c, &req).await.unwrap();
        let all = read_table(&mut c, None, "Gages", Some(&["GageID".into(), "NextDue".into()]), 10).await.unwrap();
        assert_eq!(all.rows.len(), 3);
        assert_eq!(all.rows[1]["NextDue"], serde_json::json!("2027-03-01"));
        // Unknown columns and views are refused; a bad row undoes the whole batch.
        let mut bad = Map::new();
        bad.insert("GageID".into(), "G-1".into());
        bad.insert("Nope".into(), "x".into());
        assert!(write(&mut c, &WriteRequest { schema: None, table: "Gages".into(), key_columns: vec!["GageID".into()], rows: vec![bad], insert_missing: false, dry_run: false }).await.is_err());
        assert!(write(&mut c, &WriteRequest { schema: None, table: "ActiveGages".into(), key_columns: vec!["GageID".into()], rows: vec![], insert_missing: false, dry_run: false }).await.is_err());
        // Queries can only read.
        assert_eq!(run_select(&mut c, "SELECT GageID FROM Gages WHERE Interval >= 6", 10).await.unwrap().rows.len(), 2);
        assert!(run_select(&mut c, "DELETE FROM Gages", 10).await.is_err());
        assert!(run_select(&mut c, "SELECT 1; DROP TABLE Gages", 10).await.is_err());
    }

    /// Runs against real servers when CS_TEST_PG / CS_TEST_MY are set (see the project's test notes).
    async fn server_roundtrip(spec: ConnSpec, pw: &str, table: &str, key: &str, date_col: &str, num_col: &str) {
        let mut c = connect(&spec, Some(pw.into())).await.unwrap();
        println!("{}", describe(&mut c).await.unwrap());
        let t = tables(&mut c).await.unwrap();
        let info = t.iter().find(|x| x.name.eq_ignore_ascii_case(table)).expect("table listed");
        assert!(info.columns.iter().any(|c| c.name == key && c.key), "key column marked");
        let r = read_table(&mut c, None, table, None, 100).await.unwrap();
        println!("{:?}", r.rows.first());
        let mut upd = Map::new();
        upd.insert(key.into(), r.rows[0][key].clone());
        upd.insert(date_col.into(), "2031-05-06".into());
        upd.insert(num_col.into(), serde_json::json!(77.25));
        let mut add = Map::new();
        add.insert(key.into(), "NEW-1".into());
        add.insert(date_col.into(), "2030-01-02".into());
        add.insert(num_col.into(), Value::Null);
        let req = WriteRequest { schema: Some(info.schema.clone()), table: info.name.clone(), key_columns: vec![key.into()], rows: vec![upd, add], insert_missing: true, dry_run: true };
        let dry = write(&mut c, &req).await.unwrap();
        assert_eq!((dry.updated, dry.inserted), (1, 1));
        assert_eq!(read_table(&mut c, None, table, None, 100).await.unwrap().rows.len(), r.rows.len(), "dry run rolled back");
        write(&mut c, &WriteRequest { dry_run: false, ..req }).await.unwrap();
        let after = read_table(&mut c, None, table, None, 100).await.unwrap();
        let first = after.rows.iter().find(|x| x[key] == r.rows[0][key]).unwrap();
        assert_eq!(first[date_col], serde_json::json!("2031-05-06"));
        assert_eq!(first[num_col], serde_json::json!(77.25));
        assert!(after.rows.iter().any(|x| x[key] == serde_json::json!("NEW-1")));
        let sel = format!("SELECT * FROM {}", q(&c, table));
        assert!(run_select(&mut c, &sel, 5).await.is_ok());
    }

    #[tokio::test]
    async fn postgres_roundtrip() {
        if std::env::var("CS_TEST_PG").is_err() {
            return;
        }
        let spec = ConnSpec { kind: "postgres".into(), host: Some("127.0.0.1".into()), user: Some("postgres".into()), database: Some("gagetrak".into()), ..Default::default() };
        server_roundtrip(spec, "pgpass", "gages", "Gage ID", "Next Due Date", "Cal Cost").await;
    }

    #[tokio::test]
    async fn mysql_roundtrip() {
        if std::env::var("CS_TEST_MY").is_err() {
            return;
        }
        let spec = ConnSpec { kind: "mysql".into(), host: Some("127.0.0.1".into()), user: Some("cs".into()), database: Some("gt".into()), ..Default::default() };
        server_roundtrip(spec, "mypass", "Gages", "GageID", "NextDueDate", "Price").await;
    }
}
