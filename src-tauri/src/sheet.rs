//! Spreadsheet connections: an Excel workbook (.xlsx, .xlsm, .xls, .ods to read; .xlsx to write) or
//! a CSV file, used like a database. Each worksheet is a table whose first row holds the column
//! names; a CSV file is one table named after the file.
//!
//! This lets the same feeds, column mapping and preview that work with SQL databases read from and
//! write to a spreadsheet. Writing changes rows by their key column and adds missing ones; the
//! file is written to a temporary copy first and then swapped in, so a failed write never leaves
//! half a file.

use crate::ext::{ColumnInfo, ExtError, ExtResult, RowsResult, TableInfo, WriteRequest, WriteResult};
use calamine::{open_workbook_auto, Data, Reader};
use serde_json::{Map, Value};
use std::path::{Path, PathBuf};

fn err<T>(m: impl Into<String>) -> ExtResult<T> {
    Err(ExtError(m.into()))
}

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Csv,
    Excel,
}

fn kind_of(path: &Path) -> ExtResult<Kind> {
    match path.extension().and_then(|e| e.to_str()).map(|e| e.to_ascii_lowercase()).as_deref() {
        Some("csv") | Some("txt") | Some("tsv") => Ok(Kind::Csv),
        Some("xlsx") | Some("xlsm") | Some("xls") | Some("xlsb") | Some("ods") => Ok(Kind::Excel),
        _ => err("Use a .csv, .xlsx, .xlsm, .xls or .ods file."),
    }
}

fn path_of(file: &Option<String>) -> ExtResult<PathBuf> {
    match file.as_ref().map(|s| s.trim()).filter(|s| !s.is_empty()) {
        Some(f) => Ok(PathBuf::from(f)),
        None => err("Pick the spreadsheet file."),
    }
}

/// One sheet: its column names and its rows (as text or numbers), in file order.
struct Sheet {
    name: String,
    header: Vec<String>,
    rows: Vec<Vec<Value>>,
}

/// An Excel date serial number as an ISO date (or date and time).
fn excel_date(serial: f64) -> Value {
    let base = chrono::NaiveDate::from_ymd_opt(1899, 12, 30).unwrap().and_hms_opt(0, 0, 0).unwrap();
    let ms = (serial * 86_400_000.0).round() as i64;
    let dt = base + chrono::Duration::milliseconds(ms);
    if dt.format("%H:%M:%S").to_string() == "00:00:00" {
        Value::String(dt.format("%Y-%m-%d").to_string())
    } else {
        Value::String(dt.format("%Y-%m-%d %H:%M:%S").to_string())
    }
}

fn cell_value(d: &Data) -> Value {
    match d {
        Data::Empty => Value::Null,
        Data::Int(i) => Value::from(*i),
        Data::Float(f) => {
            if f.fract() == 0.0 && f.abs() < 9e15 {
                Value::from(*f as i64)
            } else {
                serde_json::Number::from_f64(*f).map(Value::Number).unwrap_or(Value::Null)
            }
        }
        Data::String(s) => {
            let t = s.trim();
            if t.is_empty() {
                Value::Null
            } else {
                Value::String(t.to_string())
            }
        }
        Data::Bool(b) => Value::Bool(*b),
        Data::DateTime(dt) => excel_date(dt.as_f64()),
        Data::DateTimeIso(s) | Data::DurationIso(s) => Value::String(s.clone()),
        Data::Error(_) => Value::Null,
    }
}

fn header_names(raw: Vec<String>) -> Vec<String> {
    // Blank or repeated column names get a usable name, so every column can be mapped.
    let mut seen = std::collections::HashMap::<String, usize>::new();
    raw.into_iter()
        .enumerate()
        .map(|(i, h)| {
            let base = if h.trim().is_empty() { format!("Column {}", i + 1) } else { h.trim().to_string() };
            let n = seen.entry(base.to_lowercase()).or_insert(0);
            *n += 1;
            if *n > 1 {
                format!("{base} ({n})")
            } else {
                base
            }
        })
        .collect()
}

fn csv_delimiter(text: &str) -> u8 {
    let first = text.lines().next().unwrap_or("");
    let count = |c: char| first.matches(c).count();
    if count('\t') > count(',') && count('\t') >= count(';') {
        b'\t'
    } else if count(';') > count(',') {
        b';'
    } else {
        b','
    }
}

fn read_csv(path: &Path) -> ExtResult<Sheet> {
    let bytes = std::fs::read(path).map_err(|e| ExtError(format!("Couldn't read {}: {e}", path.display())))?;
    let text = String::from_utf8_lossy(bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(&bytes)).into_owned();
    let mut r = csv::ReaderBuilder::new().has_headers(false).flexible(true).delimiter(csv_delimiter(&text)).from_reader(text.as_bytes());
    let mut records = r.records();
    let header = match records.next() {
        Some(h) => header_names(h.map_err(|e| ExtError(e.to_string()))?.iter().map(String::from).collect()),
        None => Vec::new(),
    };
    let mut rows = Vec::new();
    for rec in records {
        let rec = rec.map_err(|e| ExtError(e.to_string()))?;
        let row: Vec<Value> = (0..header.len()).map(|i| rec.get(i).map(|s| s.trim()).filter(|s| !s.is_empty()).map(|s| Value::String(s.into())).unwrap_or(Value::Null)).collect();
        if row.iter().all(|v| v.is_null()) {
            continue;
        }
        rows.push(row);
    }
    let name = path.file_stem().and_then(|s| s.to_str()).unwrap_or("Sheet1").to_string();
    Ok(Sheet { name, header, rows })
}

fn read_excel(path: &Path) -> ExtResult<Vec<Sheet>> {
    let mut wb = open_workbook_auto(path).map_err(|e| ExtError(format!("Couldn't open {}: {e}", path.display())))?;
    let mut out = Vec::new();
    for name in wb.sheet_names().to_vec() {
        let range = wb.worksheet_range(&name).map_err(|e| ExtError(format!("Couldn't read sheet {name}: {e}")))?;
        let mut it = range.rows();
        // The header is the first row with anything in it.
        let mut header = Vec::new();
        for r in it.by_ref() {
            if r.iter().any(|c| !matches!(c, Data::Empty)) {
                header = header_names(r.iter().map(|c| match cell_value(c) {
                    Value::String(s) => s,
                    Value::Null => String::new(),
                    v => v.to_string(),
                }).collect());
                break;
            }
        }
        let mut rows = Vec::new();
        for r in it {
            let row: Vec<Value> = (0..header.len()).map(|i| r.get(i).map(cell_value).unwrap_or(Value::Null)).collect();
            if row.iter().all(|v| v.is_null()) {
                continue;
            }
            rows.push(row);
        }
        out.push(Sheet { name, header, rows });
    }
    Ok(out)
}

fn read_all(path: &Path) -> ExtResult<Vec<Sheet>> {
    match kind_of(path)? {
        Kind::Csv => Ok(vec![read_csv(path)?]),
        Kind::Excel => read_excel(path),
    }
}

fn find<'a>(sheets: &'a [Sheet], table: &str) -> ExtResult<&'a Sheet> {
    sheets.iter().find(|s| s.name.eq_ignore_ascii_case(table)).ok_or_else(|| ExtError(format!("There's no sheet called {table}.")))
}

fn info(s: &Sheet) -> TableInfo {
    TableInfo {
        schema: String::new(),
        name: s.name.clone(),
        kind: "table".into(),
        columns: s.header.iter().map(|h| ColumnInfo { name: h.clone(), data_type: "text".into(), nullable: true, key: false }).collect(),
    }
}

// ---------------------------------------------------------------------------------------------
// What the connection commands call
// ---------------------------------------------------------------------------------------------

pub fn describe(file: &Option<String>) -> ExtResult<String> {
    let path = path_of(file)?;
    let kind = kind_of(&path)?;
    if !path.exists() {
        return Ok(format!("{} not there yet: it's created the first time something is written to it", path.display()));
    }
    let sheets = read_all(&path)?;
    let rows: usize = sheets.iter().map(|s| s.rows.len()).sum();
    Ok(match kind {
        Kind::Csv => format!("CSV file · {rows} rows · {} columns", sheets[0].header.len()),
        Kind::Excel => format!("Workbook · {} sheet{} · {rows} rows", sheets.len(), if sheets.len() == 1 { "" } else { "s" }),
    })
}

pub fn tables(file: &Option<String>) -> ExtResult<Vec<TableInfo>> {
    let path = path_of(file)?;
    kind_of(&path)?;
    if !path.exists() {
        return Ok(Vec::new());
    }
    Ok(read_all(&path)?.iter().map(info).collect())
}

pub fn read_table(file: &Option<String>, table: &str, columns: Option<&[String]>, limit: usize) -> ExtResult<RowsResult> {
    let path = path_of(file)?;
    let sheets = read_all(&path)?;
    let s = find(&sheets, table)?;
    let idx: Vec<usize> = match columns {
        Some(want) if !want.is_empty() => want
            .iter()
            .map(|w| s.header.iter().position(|h| h.eq_ignore_ascii_case(w)).ok_or_else(|| ExtError(format!("{table} has no column {w}."))))
            .collect::<ExtResult<_>>()?,
        _ => (0..s.header.len()).collect(),
    };
    let cols: Vec<String> = idx.iter().map(|&i| s.header[i].clone()).collect();
    let rows = s.rows.iter().take(limit).map(|r| idx.iter().map(|&i| (s.header[i].clone(), r[i].clone())).collect::<Map<String, Value>>()).collect();
    Ok(RowsResult { columns: cols, rows, truncated: s.rows.len() > limit })
}

/// Text for comparing keys: 1001, 1001.0 and "1001" are the same gauge.
fn key_text(v: &Value) -> String {
    match v {
        Value::Null => String::new(),
        Value::String(s) => s.trim().to_lowercase(),
        Value::Number(n) => n.as_f64().map(|f| if f.fract() == 0.0 { format!("{}", f as i64) } else { f.to_string() }).unwrap_or_else(|| n.to_string()),
        v => v.to_string(),
    }
}

/// Changes rows by key and adds the missing ones. New columns go on the end of the header. A file
/// or sheet that isn't there yet is created.
pub fn write(file: &Option<String>, req: &WriteRequest) -> ExtResult<WriteResult> {
    if req.key_columns.is_empty() {
        return err("Pick the column that identifies a row (e.g. the gauge ID).");
    }
    let path = path_of(file)?;
    let kind = kind_of(&path)?;
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    if kind == Kind::Excel && ext != "xlsx" && ext != "xlsm" {
        return err(format!(".{ext} files can be read but not written. Save it as .xlsx (or .csv) to write to it."));
    }
    let mut sheets = if path.exists() { read_all(&path)? } else { Vec::new() };
    let pos = match sheets.iter().position(|s| s.name.eq_ignore_ascii_case(&req.table)) {
        Some(p) => p,
        None => {
            if kind == Kind::Csv && !sheets.is_empty() {
                return err("A CSV file has one table only.");
            }
            sheets.push(Sheet { name: req.table.clone(), header: Vec::new(), rows: Vec::new() });
            sheets.len() - 1
        }
    };
    let s = &mut sheets[pos];
    let mut res = WriteResult { dry_run: req.dry_run, ..Default::default() };
    let col = |header: &mut Vec<String>, name: &str| -> usize {
        match header.iter().position(|h| h.eq_ignore_ascii_case(name)) {
            Some(i) => i,
            None => {
                header.push(name.to_string());
                header.len() - 1
            }
        }
    };
    let key_idx: Vec<usize> = req.key_columns.iter().map(|k| col(&mut s.header, k)).collect();
    for r in s.rows.iter_mut() {
        r.resize(s.header.len(), Value::Null);
    }
    for row in &req.rows {
        let keys: Vec<String> = req.key_columns.iter().map(|k| row.iter().find(|(c, _)| c.eq_ignore_ascii_case(k)).map(|(_, v)| key_text(v)).unwrap_or_default()).collect();
        if keys.iter().any(|k| k.is_empty()) {
            res.skipped += 1;
            continue;
        }
        let at: Vec<(usize, &Value)> = row.iter().map(|(c, v)| (col(&mut s.header, c), v)).collect();
        for r in s.rows.iter_mut() {
            r.resize(s.header.len(), Value::Null);
        }
        let found = s.rows.iter().position(|r| key_idx.iter().zip(&keys).all(|(&i, k)| key_text(&r[i]) == *k));
        match found {
            Some(i) => {
                for (c, v) in &at {
                    s.rows[i][*c] = (*v).clone();
                }
                res.updated += 1;
            }
            None if req.insert_missing => {
                let mut r = vec![Value::Null; s.header.len()];
                for (c, v) in &at {
                    r[*c] = (*v).clone();
                }
                s.rows.push(r);
                res.inserted += 1;
            }
            None => res.skipped += 1,
        }
    }
    if req.dry_run {
        return Ok(res);
    }
    // Write next to it, then swap it in.
    let tmp = path.with_extension(format!("{ext}.writing"));
    let written = match kind {
        Kind::Csv => write_csv(&tmp, &sheets[pos]),
        Kind::Excel => write_xlsx(&tmp, &sheets),
    };
    if let Err(e) = written {
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }
    std::fs::rename(&tmp, &path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        ExtError(format!("Couldn't replace {} (is it open in Excel?): {e}", path.display()))
    })?;
    Ok(res)
}

fn text_of(v: &Value) -> String {
    match v {
        Value::Null => String::new(),
        Value::String(s) => s.clone(),
        Value::Bool(b) => if *b { "TRUE".into() } else { "FALSE".into() },
        v => v.to_string(),
    }
}

fn write_csv(path: &Path, s: &Sheet) -> ExtResult<()> {
    let mut w = csv::Writer::from_path(path).map_err(|e| ExtError(e.to_string()))?;
    w.write_record(&s.header).map_err(|e| ExtError(e.to_string()))?;
    for r in &s.rows {
        w.write_record(r.iter().map(text_of)).map_err(|e| ExtError(e.to_string()))?;
    }
    w.flush().map_err(|e| ExtError(e.to_string()))
}

fn is_iso_date(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 10 && b[4] == b'-' && b[7] == b'-' && s.chars().enumerate().all(|(i, c)| i == 4 || i == 7 || c.is_ascii_digit())
}

fn write_xlsx(path: &Path, sheets: &[Sheet]) -> ExtResult<()> {
    use rust_xlsxwriter::{ExcelDateTime, Format, Workbook};
    let x = |e: rust_xlsxwriter::XlsxError| ExtError(e.to_string());
    let mut wb = Workbook::new();
    let bold = Format::new().set_bold();
    let date = Format::new().set_num_format("yyyy-mm-dd");
    for s in sheets {
        let ws = wb.add_worksheet();
        ws.set_name(&s.name).map_err(x)?;
        for (c, h) in s.header.iter().enumerate() {
            ws.write_string_with_format(0, c as u16, h, &bold).map_err(x)?;
        }
        for (r, row) in s.rows.iter().enumerate() {
            let r = r as u32 + 1;
            for (c, v) in row.iter().enumerate() {
                let c = c as u16;
                match v {
                    Value::Null => {}
                    Value::Bool(b) => {
                        ws.write_boolean(r, c, *b).map_err(x)?;
                    }
                    Value::Number(n) => {
                        ws.write_number(r, c, n.as_f64().unwrap_or(0.0)).map_err(x)?;
                    }
                    Value::String(t) if is_iso_date(t) => match ExcelDateTime::parse_from_str(t) {
                        Ok(d) => {
                            ws.write_datetime_with_format(r, c, &d, &date).map_err(x)?;
                        }
                        Err(_) => {
                            ws.write_string(r, c, t).map_err(x)?;
                        }
                    },
                    v => {
                        ws.write_string(r, c, text_of(v)).map_err(x)?;
                    }
                }
            }
        }
        if !s.header.is_empty() {
            ws.set_freeze_panes(1, 0).map_err(x)?;
        }
    }
    wb.save(path).map_err(x)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn req(table: &str, rows: Vec<Value>, insert: bool, dry: bool) -> WriteRequest {
        WriteRequest {
            schema: None,
            table: table.into(),
            key_columns: vec!["Gage ID".into()],
            rows: rows.into_iter().map(|v| v.as_object().unwrap().clone()).collect(),
            insert_missing: insert,
            dry_run: dry,
        }
    }

    #[test]
    fn csv_and_xlsx_round_trip() {
        let dir = std::env::temp_dir().join(format!("cs-sheet-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        // CSV: semicolons, BOM, a blank header, a numeric key.
        let csv = dir.join("gages.csv");
        std::fs::write(&csv, "\u{FEFF}Gage ID;Description;;Due\n1001;Caliper;x;2027-01-05\n1002;Mic;;\n").unwrap();
        let f = Some(csv.display().to_string());
        let t = tables(&f).unwrap();
        assert_eq!(t[0].name, "gages");
        assert_eq!(t[0].columns.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(), vec!["Gage ID", "Description", "Column 3", "Due"]);
        let r = read_table(&f, "gages", None, 10).unwrap();
        assert_eq!(r.rows.len(), 2);
        assert_eq!(r.rows[0]["Due"], Value::String("2027-01-05".into()));
        let dry = write(&f, &req("gages", vec![serde_json::json!({"Gage ID": "1002", "Due": "2027-03-01"}), serde_json::json!({"Gage ID": "1003", "Description": "Pin"})], true, true)).unwrap();
        assert_eq!((dry.updated, dry.inserted), (1, 1));
        assert_eq!(read_table(&f, "gages", None, 10).unwrap().rows.len(), 2, "dry run writes nothing");
        write(&f, &req("gages", vec![serde_json::json!({"Gage ID": 1002, "Due": "2027-03-01", "Owner": "QA"}), serde_json::json!({"Gage ID": "1003", "Description": "Pin"})], true, false)).unwrap();
        let r = read_table(&f, "gages", None, 10).unwrap();
        assert_eq!(r.rows.len(), 3);
        assert_eq!(r.columns.last().unwrap(), "Owner");
        assert_eq!(r.rows[1]["Due"], Value::String("2027-03-01".into()));
        assert!(!dir.join("gages.csv.writing").exists());

        // xlsx: created on first write, two sheets, dates written as dates and read back the same.
        let x = dir.join("book.xlsx");
        let fx = Some(x.display().to_string());
        assert!(tables(&fx).unwrap().is_empty());
        write(&fx, &req("Gages", vec![serde_json::json!({"Gage ID": "A-1", "Due": "2027-01-05", "Interval": 12})], true, false)).unwrap();
        write(&fx, &req("Other", vec![serde_json::json!({"Gage ID": "B-1"})], true, false)).unwrap();
        write(&fx, &req("Gages", vec![serde_json::json!({"Gage ID": "A-1", "Interval": 6}), serde_json::json!({"Gage ID": "A-2"})], false, false)).unwrap();
        let t = tables(&fx).unwrap();
        assert_eq!(t.iter().map(|s| s.name.as_str()).collect::<Vec<_>>(), vec!["Gages", "Other"]);
        let r = read_table(&fx, "Gages", None, 10).unwrap();
        assert_eq!(r.rows.len(), 1, "A-2 skipped: insert off");
        assert_eq!(r.rows[0]["Due"], Value::String("2027-01-05".into()));
        assert_eq!(r.rows[0]["Interval"], Value::from(6));
        assert!(describe(&fx).unwrap().contains("2 sheets"));
        assert!(write(&Some(dir.join("x.xls").display().to_string()), &req("S", vec![], true, false)).is_err());
    }
}
