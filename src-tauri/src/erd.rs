//! SQL DDL → ERD 모델 및 Mermaid `erDiagram` 변환 (SPEC §4.7, §10 P3b).
//!
//! - Rust가 ERD 모델(`Table`/`Column`/`Relation`/`Unsupported`)을 소유한다.
//! - PostgreSQL·MySQL·SQLite 방언을 지원하며, 식별자 원문(한글·인용·대소문자·스키마)을 보존한다.
//! - 복합 FK는 관계 1개로 유지하고, 카디널리티는 SPEC §4.7 표와 방언별 NULL 규칙을 따른다.

use crate::commands::CmdError;
use serde::Serialize;
use sqlparser::ast::{
    AlterTableOperation, ColumnDef, ColumnOption, CommentObject, CreateIndex, CreateTable,
    DataType, Expr, ForeignKeyConstraint, Ident, IndexColumn, ObjectName, Spanned,
    SqliteTableOption, Statement, TableConstraint,
};
use sqlparser::dialect::{Dialect, MySqlDialect, PostgreSqlDialect, SQLiteDialect};
use sqlparser::parser::Parser;
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SqlDialect {
    Postgres,
    MySql,
    Sqlite,
}

impl SqlDialect {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Postgres => "postgresql",
            Self::MySql => "mysql",
            Self::Sqlite => "sqlite",
        }
    }

    fn parse_name(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "postgres" | "postgresql" | "pg" | "pgsql" => Some(Self::Postgres),
            "mysql" | "mariadb" => Some(Self::MySql),
            "sqlite" | "sqlite3" => Some(Self::Sqlite),
            _ => None,
        }
    }

    fn box_dialect(self) -> Box<dyn Dialect> {
        match self {
            Self::Postgres => Box::new(PostgreSqlDialect {}),
            Self::MySql => Box::new(MySqlDialect {}),
            Self::Sqlite => Box::new(SQLiteDialect {}),
        }
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ErdResult {
    pub dialect: String,
    pub tables: Vec<ErdTable>,
    pub relations: Vec<ErdRelation>,
    pub unsupported: Vec<ErdUnsupported>,
    pub mermaid: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ErdTable {
    /// Mermaid 엔티티 ID (충돌 없는 ASCII 이름 또는 별칭 `T1`, `T2`, …)
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub schema: Option<String>,
    /// 원문 테이블 이름 (인용 부호 안 문자·대소문자·한글 보존)
    pub name: String,
    /// 스키마 포함 표시 이름
    pub display_name: String,
    pub quoted: bool,
    pub columns: Vec<ErdColumn>,
    pub pk: Vec<String>,
    pub uniques: Vec<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ErdColumn {
    pub name: String,
    #[serde(rename = "type")]
    pub data_type: String,
    pub nullable: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub comment: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ErdRelation {
    pub id: String,
    pub child: String,
    pub child_cols: Vec<String>,
    pub parent: String,
    pub parent_cols: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub parent_card: String,
    pub child_card: String,
    pub identifying: bool,
    pub cardinality: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ErdUnsupported {
    pub span: String,
    pub reason: String,
}

/// 내부 테이블 조립 상태
struct TableDraft {
    schema: Option<String>,
    schema_quoted: bool,
    name: String,
    quoted: bool,
    columns: Vec<ColDraft>,
    pk: Vec<String>,
    uniques: Vec<Vec<String>>,
    without_rowid: bool,
    strict: bool,
}

struct ColDraft {
    name: String,
    quoted: bool,
    data_type: String,
    is_exact_integer: bool,
    explicit_not_null: bool,
    comment: Option<String>,
}

struct PendingFk {
    child_idx: usize,
    child_cols: Vec<String>,
    parent_schema: Option<String>,
    parent_schema_quoted: bool,
    parent_name: String,
    parent_quoted: bool,
    parent_cols: Vec<String>,
    name: Option<String>,
}

/// Tauri 명령: SQL DDL 문자열을 ERD 모델과 Mermaid `erDiagram`으로 변환한다 (SPEC §2.5, §4.7).
#[tauri::command]
pub async fn ddl_to_erd(sql: String, dialect: Option<String>) -> Result<ErdResult, CmdError> {
    if sql.len() > 2 * 1024 * 1024 {
        return Err(CmdError::new("TooLarge", "SQL DDL 크기가 2MB를 초과합니다"));
    }
    tauri::async_runtime::spawn_blocking(move || convert_ddl(&sql, dialect.as_deref()))
        .await
        .map_err(|_| CmdError::new("IoError", "DDL 변환 작업이 중단되었습니다"))?
}

/// 방언 자동 추정: 명시 방언이 없으면 구문 힌트 → 다중 시도 순으로 선택한다.
/// 다중 시도에서 전체 파싱에 성공하면 결과를 함께 돌려줘 중복 파싱을 피한다.
fn detect_dialect(sql: &str) -> (SqlDialect, Option<Vec<Statement>>) {
    let upper = sql.to_ascii_uppercase();
    if sql.contains('`')
        || upper.contains("AUTO_INCREMENT")
        || upper.contains("ENGINE=")
        || upper.contains("ENGINE =")
    {
        return (SqlDialect::MySql, None);
    }
    if upper.contains("AUTOINCREMENT")
        || upper.contains("WITHOUT ROWID")
        || upper.contains(") STRICT")
        || upper.contains(")STRICT")
    {
        return (SqlDialect::Sqlite, None);
    }
    if upper.contains("BIGSERIAL")
        || upper.contains("SERIAL")
        || upper.contains("TIMESTAMPTZ")
        || upper.contains("JSONB")
        || sql.contains("::")
    {
        return (SqlDialect::Postgres, None);
    }
    // 힌트가 없으면 PostgreSQL → MySQL → SQLite 순으로 전체 파싱 성공하는 첫 방언을 고른다.
    for cand in [SqlDialect::Postgres, SqlDialect::MySql, SqlDialect::Sqlite] {
        if let Ok(stmts) = Parser::parse_sql(cand.box_dialect().as_ref(), sql) {
            return (cand, Some(stmts));
        }
    }
    (SqlDialect::Postgres, None)
}

/// 세미콜론 기준 문장 분할 (문자열 리터럴·식별자 인용·주석 보존). 전체 파싱 실패 시 문장별 폴백용.
fn split_statements(sql: &str) -> Vec<(usize, String)> {
    let mut out = Vec::new();
    let bytes = sql.as_bytes();
    let mut i = 0usize;
    let mut start = 0usize;
    let mut start_line = 1usize;
    let mut line = 1usize;
    let mut in_single = false;
    let mut in_double = false;
    let mut in_backtick = false;
    let mut in_line_comment = false;
    let mut in_block_comment = false;

    while i < bytes.len() {
        let b = bytes[i];
        let next = bytes.get(i + 1).copied();
        if b == b'\n' {
            line += 1;
            in_line_comment = false;
            i += 1;
            continue;
        }
        if in_line_comment {
            i += 1;
            continue;
        }
        if in_block_comment {
            if b == b'*' && next == Some(b'/') {
                in_block_comment = false;
                i += 2;
            } else {
                i += 1;
            }
            continue;
        }
        if in_single {
            if b == b'\'' {
                if next == Some(b'\'') {
                    i += 2;
                    continue;
                }
                in_single = false;
            }
            i += 1;
            continue;
        }
        if in_double {
            if b == b'"' {
                if next == Some(b'"') {
                    i += 2;
                    continue;
                }
                in_double = false;
            }
            i += 1;
            continue;
        }
        if in_backtick {
            if b == b'`' {
                if next == Some(b'`') {
                    i += 2;
                    continue;
                }
                in_backtick = false;
            }
            i += 1;
            continue;
        }
        match b {
            b'-' if next == Some(b'-') => {
                in_line_comment = true;
                i += 2;
            }
            b'/' if next == Some(b'*') => {
                in_block_comment = true;
                i += 2;
            }
            b'\'' => {
                in_single = true;
                i += 1;
            }
            b'"' => {
                in_double = true;
                i += 1;
            }
            b'`' => {
                in_backtick = true;
                i += 1;
            }
            b';' => {
                let seg = sql[start..=i].trim();
                if !seg.is_empty() {
                    out.push((start_line, seg.to_string()));
                }
                i += 1;
                start = i;
                start_line = line;
            }
            _ => i += 1,
        }
    }
    let tail = sql[start..].trim();
    if !tail.is_empty() {
        out.push((start_line, tail.to_string()));
    }
    out
}

fn parse_with_fallback(sql: &str, dialect: SqlDialect) -> (Vec<Statement>, Vec<ErdUnsupported>) {
    let d = dialect.box_dialect();
    if let Ok(stmts) = Parser::parse_sql(d.as_ref(), sql) {
        return (stmts, Vec::new());
    }
    let mut stmts = Vec::new();
    let mut unsupported = Vec::new();
    for (line, seg) in split_statements(sql) {
        if seg.trim().trim_end_matches(';').trim().is_empty() {
            continue;
        }
        match Parser::parse_sql(d.as_ref(), &seg) {
            Ok(mut parsed) => stmts.append(&mut parsed),
            Err(err) => {
                let preview: String = seg.lines().next().unwrap_or("").trim().chars().take(80).collect();
                unsupported.push(ErdUnsupported {
                    span: format!("L{line}: {preview}"),
                    reason: format!("구문을 해석하지 못했습니다: {err}"),
                });
            }
        }
    }
    (stmts, unsupported)
}

fn extract_table_name(name: &ObjectName) -> (Option<String>, bool, String, bool) {
    let parts: Vec<&Ident> = name.0.iter().filter_map(|p| p.as_ident()).collect();
    match parts.as_slice() {
        [] => (None, false, name.to_string(), false),
        [only] => (None, false, only.value.clone(), only.quote_style.is_some()),
        [.., schema, table] => (
            Some(schema.value.clone()),
            schema.quote_style.is_some(),
            table.value.clone(),
            table.quote_style.is_some(),
        ),
    }
}

fn ident_eq(a: &str, a_quoted: bool, b: &str, b_quoted: bool) -> bool {
    if a_quoted && b_quoted {
        a == b
    } else {
        a.eq_ignore_ascii_case(b)
    }
}

fn find_table(
    tables: &[TableDraft],
    schema: Option<&str>,
    schema_quoted: bool,
    name: &str,
    quoted: bool,
) -> Option<usize> {
    // 1차: 스키마·인용 정확 매칭
    if let Some(idx) = tables.iter().position(|t| {
        let schema_ok = match (t.schema.as_deref(), schema) {
            (Some(a), Some(b)) => ident_eq(a, t.schema_quoted, b, schema_quoted),
            (None, None) => true,
            _ => false,
        };
        schema_ok && ident_eq(&t.name, t.quoted, name, quoted)
    }) {
        return Some(idx);
    }
    // 2차: 스키마 없이 참조했고 이름이 유일하게 일치하면 매칭
    if schema.is_none() {
        let mut hits = tables.iter().enumerate().filter(|(_, t)| ident_eq(&t.name, t.quoted, name, quoted));
        if let (Some((idx, _)), None) = (hits.next(), hits.next()) {
            return Some(idx);
        }
    }
    None
}

fn find_col<'a>(table: &'a TableDraft, name: &str) -> Option<&'a ColDraft> {
    table
        .columns
        .iter()
        .find(|c| c.name == name)
        .or_else(|| table.columns.iter().find(|c| c.name.eq_ignore_ascii_case(name)))
}

fn canonical_col_name(table: &TableDraft, raw: &str) -> String {
    find_col(table, raw).map(|c| c.name.clone()).unwrap_or_else(|| raw.to_string())
}

fn index_col_name(ic: &IndexColumn) -> Option<String> {
    match &ic.column.expr {
        Expr::Identifier(id) => Some(id.value.clone()),
        Expr::CompoundIdentifier(ids) => ids.last().map(|id| id.value.clone()),
        _ => None,
    }
}

fn is_exact_sqlite_integer(dt: &DataType) -> bool {
    match dt {
        DataType::Integer(None) => true,
        DataType::Custom(name, params) if params.is_empty() => {
            name.to_string().eq_ignore_ascii_case("INTEGER")
        }
        _ => false,
    }
}

fn format_span(sp: sqlparser::tokenizer::Span, fallback: &str) -> String {
    if sp.start.line > 0 {
        if sp.end.line > sp.start.line {
            format!("L{}-L{}: {}", sp.start.line, sp.end.line, fallback)
        } else {
            format!("L{}: {}", sp.start.line, fallback)
        }
    } else {
        fallback.to_string()
    }
}

fn add_unique_set(target: &mut Vec<Vec<String>>, cols: Vec<String>) {
    if cols.is_empty() {
        return;
    }
    let norm: HashSet<String> = cols.iter().map(|c| c.to_lowercase()).collect();
    if !target.iter().any(|u| u.iter().map(|c| c.to_lowercase()).collect::<HashSet<_>>() == norm) {
        target.push(cols);
    }
}

fn push_pk_cols(target: &mut Vec<String>, cols: Vec<String>) {
    for c in cols {
        if !target.iter().any(|x| x.eq_ignore_ascii_case(&c)) {
            target.push(c);
        }
    }
}

fn process_column(
    table: &mut TableDraft,
    table_idx: usize,
    col: &ColumnDef,
    fks: &mut Vec<PendingFk>,
    unsupported: &mut Vec<ErdUnsupported>,
) {
    let col_name = col.name.value.clone();
    let mut explicit_not_null = false;
    let mut comment = None;

    for opt_def in &col.options {
        match &opt_def.option {
            ColumnOption::NotNull => explicit_not_null = true,
            ColumnOption::Null => {}
            ColumnOption::PrimaryKey(_) => push_pk_cols(&mut table.pk, vec![col_name.clone()]),
            ColumnOption::Unique(_) => add_unique_set(&mut table.uniques, vec![col_name.clone()]),
            ColumnOption::ForeignKey(fk) => {
                let (ps, psq, pn, pq) = extract_table_name(&fk.foreign_table);
                let parent_cols: Vec<String> = fk.referred_columns.iter().map(|id| id.value.clone()).collect();
                let name = fk.name.as_ref().or(opt_def.name.as_ref()).map(|i| i.value.clone());
                fks.push(PendingFk {
                    child_idx: table_idx,
                    child_cols: vec![col_name.clone()],
                    parent_schema: ps,
                    parent_schema_quoted: psq,
                    parent_name: pn,
                    parent_quoted: pq,
                    parent_cols,
                    name,
                });
            }
            ColumnOption::Comment(c) => comment = Some(c.clone()),
            ColumnOption::Check(chk) => {
                let preview: String = chk.to_string().chars().take(60).collect();
                unsupported.push(ErdUnsupported {
                    span: format_span(chk.span(), &format!("{}.{} CHECK", table.name, col_name)),
                    reason: format!("CHECK 제약은 ERD에 표현되지 않습니다: {preview}"),
                });
            }
            ColumnOption::Default(_)
            | ColumnOption::DialectSpecific(_)
            | ColumnOption::CharacterSet(_)
            | ColumnOption::Collation(_)
            | ColumnOption::Generated { .. }
            | ColumnOption::Identity(_)
            | ColumnOption::OnUpdate(_) => {}
            other => {
                let preview: String = other.to_string().chars().take(60).collect();
                unsupported.push(ErdUnsupported {
                    span: format!("{}.{}", table.name, col_name),
                    reason: format!("미지원 컬럼 옵션: {preview}"),
                });
            }
        }
    }

    table.columns.push(ColDraft {
        name: col_name,
        quoted: col.name.quote_style.is_some(),
        data_type: col.data_type.to_string(),
        is_exact_integer: is_exact_sqlite_integer(&col.data_type),
        explicit_not_null,
        comment,
    });
}

fn process_table_constraint(
    table: &mut TableDraft,
    table_idx: usize,
    constraint: &TableConstraint,
    fks: &mut Vec<PendingFk>,
    unsupported: &mut Vec<ErdUnsupported>,
) {
    match constraint {
        TableConstraint::PrimaryKey(pk) => {
            let cols: Vec<String> = pk
                .columns
                .iter()
                .filter_map(index_col_name)
                .map(|c| canonical_col_name(table, &c))
                .collect();
            push_pk_cols(&mut table.pk, cols);
        }
        TableConstraint::Unique(uk) => {
            let cols: Vec<String> = uk
                .columns
                .iter()
                .filter_map(index_col_name)
                .map(|c| canonical_col_name(table, &c))
                .collect();
            add_unique_set(&mut table.uniques, cols);
        }
        TableConstraint::ForeignKey(fk) => push_table_fk(table, table_idx, fk, fks),
        TableConstraint::Check(chk) => {
            let preview: String = chk.to_string().chars().take(60).collect();
            unsupported.push(ErdUnsupported {
                span: format_span(chk.span(), &format!("{} CHECK", table.name)),
                reason: format!("CHECK 제약은 ERD에 표현되지 않습니다: {preview}"),
            });
        }
        TableConstraint::Index(_) | TableConstraint::FulltextOrSpatial(_) => {}
        other => {
            let preview: String = other.to_string().chars().take(60).collect();
            unsupported.push(ErdUnsupported {
                span: format_span(other.span(), &table.name),
                reason: format!("미지원 테이블 제약: {preview}"),
            });
        }
    }
}

fn push_table_fk(table: &TableDraft, table_idx: usize, fk: &ForeignKeyConstraint, fks: &mut Vec<PendingFk>) {
    let child_cols: Vec<String> = fk
        .columns
        .iter()
        .map(|id| canonical_col_name(table, &id.value))
        .collect();
    let (ps, psq, pn, pq) = extract_table_name(&fk.foreign_table);
    let parent_cols: Vec<String> = fk.referred_columns.iter().map(|id| id.value.clone()).collect();
    fks.push(PendingFk {
        child_idx: table_idx,
        child_cols,
        parent_schema: ps,
        parent_schema_quoted: psq,
        parent_name: pn,
        parent_quoted: pq,
        parent_cols,
        name: fk.name.as_ref().map(|i| i.value.clone()),
    });
}

fn process_create_table(
    ct: &CreateTable,
    tables: &mut Vec<TableDraft>,
    fks: &mut Vec<PendingFk>,
    unsupported: &mut Vec<ErdUnsupported>,
) {
    let (schema, schema_quoted, name, quoted) = extract_table_name(&ct.name);
    let without_rowid = ct
        .sqlite_table_options
        .options
        .iter()
        .any(|o| matches!(o, SqliteTableOption::WithoutRowid));
    let strict = ct
        .sqlite_table_options
        .options
        .iter()
        .any(|o| matches!(o, SqliteTableOption::Strict));

    if ct.query.is_some() {
        unsupported.push(ErdUnsupported {
            span: format_span(ct.span(), &format!("CREATE TABLE {name} AS")),
            reason: "CREATE TABLE ... AS SELECT 구문은 열 정의가 없어 ERD에 반영할 수 없습니다".into(),
        });
    }
    if ct.partition_by.is_some() {
        unsupported.push(ErdUnsupported {
            span: format_span(ct.span(), &format!("{name} PARTITION BY")),
            reason: "PARTITION BY 절은 ERD에 표현되지 않습니다".into(),
        });
    }
    if ct.inherits.is_some() {
        unsupported.push(ErdUnsupported {
            span: format_span(ct.span(), &format!("{name} INHERITS")),
            reason: "PostgreSQL INHERITS 절은 ERD에 표현되지 않습니다".into(),
        });
    }

    let table_idx = tables.len();
    let mut draft = TableDraft {
        schema,
        schema_quoted,
        name,
        quoted,
        columns: Vec::new(),
        pk: Vec::new(),
        uniques: Vec::new(),
        without_rowid,
        strict,
    };
    for col in &ct.columns {
        process_column(&mut draft, table_idx, col, fks, unsupported);
    }
    for con in &ct.constraints {
        process_table_constraint(&mut draft, table_idx, con, fks, unsupported);
    }
    tables.push(draft);
}

fn process_create_index(ci: &CreateIndex, tables: &mut [TableDraft], unsupported: &mut Vec<ErdUnsupported>) {
    if !ci.unique {
        return;
    }
    let (schema, sq, name, nq) = extract_table_name(&ci.table_name);
    if ci.predicate.is_some() {
        unsupported.push(ErdUnsupported {
            span: format_span(ci.span(), &format!("CREATE UNIQUE INDEX ON {name} WHERE ...")),
            reason: "부분 UNIQUE 인덱스(WHERE 절)는 전체 유일성을 보장하지 않아 카디널리티에 반영하지 않습니다".into(),
        });
        return;
    }
    let Some(idx) = find_table(tables, schema.as_deref(), sq, &name, nq) else { return };
    let mut cols = Vec::new();
    for ic in &ci.columns {
        if let Some(c) = index_col_name(ic) {
            cols.push(canonical_col_name(&tables[idx], &c));
        } else {
            unsupported.push(ErdUnsupported {
                span: format_span(ci.span(), &format!("UNIQUE INDEX ON {name}")),
                reason: "표현식 UNIQUE 인덱스는 카디널리티에 반영하지 않습니다".into(),
            });
            return;
        }
    }
    add_unique_set(&mut tables[idx].uniques, cols);
}

fn is_col_not_null(table: &TableDraft, col_name: &str, dialect: SqlDialect) -> bool {
    let col = find_col(table, col_name);
    if col.is_some_and(|c| c.explicit_not_null) {
        return true;
    }
    let in_pk = table.pk.iter().any(|p| p.eq_ignore_ascii_case(col_name));
    if !in_pk {
        return false;
    }
    match dialect {
        // PostgreSQL·MySQL은 PK 열이 암묵적으로 NOT NULL
        SqlDialect::Postgres | SqlDialect::MySql => true,
        // SQLite는 WITHOUT ROWID·STRICT 테이블이거나 단일 INTEGER PRIMARY KEY(rowid 별칭)일 때만 PK의 NOT NULL을 보장 (SPEC §4.7)
        SqlDialect::Sqlite => {
            table.without_rowid
                || table.strict
                || (table.pk.len() == 1 && col.is_some_and(|c| c.is_exact_integer))
        }
    }
}

fn is_fk_unique(table: &TableDraft, fk_cols: &[String]) -> bool {
    if fk_cols.is_empty() {
        return false;
    }
    let fk_set: HashSet<String> = fk_cols.iter().map(|c| c.to_lowercase()).collect();
    if !table.pk.is_empty() {
        let pk_set: HashSet<String> = table.pk.iter().map(|c| c.to_lowercase()).collect();
        if pk_set.is_subset(&fk_set) {
            return true;
        }
    }
    for u in &table.uniques {
        if !u.is_empty() {
            let u_set: HashSet<String> = u.iter().map(|c| c.to_lowercase()).collect();
            if u_set.is_subset(&fk_set) {
                return true;
            }
        }
    }
    false
}

fn is_safe_mermaid_entity_id(s: &str) -> bool {
    let mut chars = s.chars();
    let Some(first) = chars.next() else { return false };
    if !(first.is_ascii_alphabetic() || first == '_') {
        return false;
    }
    chars.all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

fn sanitize_mermaid_type(raw: &str) -> String {
    // Mermaid erDiagram 속성 타입은 공백이 없어야 하며 괄호 안 공백을 제거한다.
    let collapsed = raw
        .replace(", ", ",")
        .replace(" (", "(")
        .replace("( ", "(")
        .replace(" )", ")");
    let mut out = String::with_capacity(collapsed.len());
    for ch in collapsed.chars() {
        if ch.is_whitespace() {
            out.push('_');
        } else if ch.is_alphanumeric() || matches!(ch, '_' | '-' | '(' | ')' | '[' | ']' | '.' | ',') {
            out.push(ch);
        } else {
            out.push('_');
        }
    }
    if out.is_empty() || out.chars().next().is_some_and(|c| c.is_ascii_digit()) {
        format!("type_{out}")
    } else {
        out
    }
}

fn sanitize_mermaid_attr_name(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        if ch.is_whitespace() {
            out.push('_');
        } else if ch.is_alphanumeric() || matches!(ch, '_' | '-' | '.') {
            out.push(ch);
        } else {
            out.push('_');
        }
    }
    let upper = out.to_ascii_uppercase();
    if out.is_empty()
        || matches!(upper.as_str(), "PK" | "FK" | "UK")
        || out.chars().next().is_some_and(|c| c.is_ascii_digit())
    {
        format!("col_{out}")
    } else {
        out
    }
}

fn escape_mermaid_label(s: &str) -> String {
    s.replace('"', "'")
        .replace('%', "pct")
        .replace('\\', "/")
        .replace(['\r', '\n'], " ")
}

fn render_mermaid(tables: &[ErdTable], relations: &[ErdRelation]) -> String {
    let mut out = vec!["erDiagram".to_string()];
    // 각 테이블의 FK 열 집합(표시 배지용)
    let mut fk_cols_by_table: HashMap<&str, HashSet<String>> = HashMap::new();
    for r in relations {
        let entry = fk_cols_by_table.entry(r.child.as_str()).or_default();
        for c in &r.child_cols {
            entry.insert(c.to_lowercase());
        }
    }

    for t in tables {
        let needs_alias = t.id != t.display_name;
        if needs_alias {
            out.push(format!("  {}[\"{}\"] {{", t.id, escape_mermaid_label(&t.display_name)));
        } else {
            out.push(format!("  {} {{", t.id));
        }
        let pk_set: HashSet<String> = t.pk.iter().map(|c| c.to_lowercase()).collect();
        let uk_set: HashSet<String> = t
            .uniques
            .iter()
            .filter(|u| u.len() == 1)
            .map(|u| u[0].to_lowercase())
            .collect();
        let fk_set = fk_cols_by_table.get(t.id.as_str());

        for c in &t.columns {
            let low = c.name.to_lowercase();
            let mut keys = Vec::new();
            if pk_set.contains(&low) {
                keys.push("PK");
            }
            if fk_set.is_some_and(|s| s.contains(&low)) {
                keys.push("FK");
            }
            if uk_set.contains(&low) && !pk_set.contains(&low) {
                keys.push("UK");
            }
            let key_str = if keys.is_empty() { String::new() } else { format!(" {}", keys.join(",")) };
            let comment_str = c
                .comment
                .as_ref()
                .map(|cm| format!(" \"{}\"", escape_mermaid_label(cm)))
                .unwrap_or_default();
            out.push(format!(
                "    {} {}{}{}",
                sanitize_mermaid_type(&c.data_type),
                sanitize_mermaid_attr_name(&c.name),
                key_str,
                comment_str
            ));
        }
        out.push("  }".to_string());
    }

    for r in relations {
        let label = r
            .name
            .as_deref()
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| r.child_cols.join(", "));
        out.push(format!(
            "  {} {} {} : \"{}\"",
            r.parent,
            r.cardinality,
            r.child,
            escape_mermaid_label(&label)
        ));
    }

    out.join("\n")
}

/// SQL DDL을 파싱해 ERD 모델과 Mermaid `erDiagram` 원문을 생성한다.
pub fn convert_ddl(sql: &str, dialect_hint: Option<&str>) -> Result<ErdResult, CmdError> {
    let (dialect, pre_parsed) = match dialect_hint.map(str::trim).filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("auto")) {
        Some(name) => (
            SqlDialect::parse_name(name)
                .ok_or_else(|| CmdError::new("InvalidDialect", "지원 방언은 postgresql, mysql, sqlite입니다"))?,
            None,
        ),
        None => detect_dialect(sql),
    };

    let (stmts, mut unsupported) = match pre_parsed {
        Some(stmts) => (stmts, Vec::new()),
        None => parse_with_fallback(sql, dialect),
    };
    let mut drafts: Vec<TableDraft> = Vec::new();
    let mut pending_fks: Vec<PendingFk> = Vec::new();

    for stmt in &stmts {
        match stmt {
            Statement::CreateTable(ct) => process_create_table(ct, &mut drafts, &mut pending_fks, &mut unsupported),
            Statement::CreateIndex(ci) => process_create_index(ci, &mut drafts, &mut unsupported),
            Statement::AlterTable(at) => {
                let (schema, sq, name, nq) = extract_table_name(&at.name);
                if let Some(idx) = find_table(&drafts, schema.as_deref(), sq, &name, nq) {
                    for op in &at.operations {
                        match op {
                            AlterTableOperation::AddConstraint { constraint, .. } => {
                                process_table_constraint(&mut drafts[idx], idx, constraint, &mut pending_fks, &mut unsupported);
                            }
                            AlterTableOperation::AddColumn { column_def, .. } => {
                                process_column(&mut drafts[idx], idx, column_def, &mut pending_fks, &mut unsupported);
                            }
                            other => {
                                let preview: String = other.to_string().chars().take(60).collect();
                                unsupported.push(ErdUnsupported {
                                    span: format_span(at.span(), &format!("ALTER TABLE {name}")),
                                    reason: format!("미지원 ALTER TABLE 작업: {preview}"),
                                });
                            }
                        }
                    }
                } else {
                    unsupported.push(ErdUnsupported {
                        span: format_span(at.span(), &format!("ALTER TABLE {name}")),
                        reason: format!("대상 테이블 `{name}` 정의를 찾지 못했습니다"),
                    });
                }
            }
            Statement::Comment { object_type, object_name, comment: Some(text), .. }
                if matches!(object_type, CommentObject::Column) =>
            {
                let parts: Vec<&Ident> = object_name.0.iter().filter_map(|p| p.as_ident()).collect();
                if parts.len() >= 2 {
                    let col_id = parts[parts.len() - 1];
                    let tbl_id = parts[parts.len() - 2];
                    let schema = if parts.len() >= 3 { Some(parts[parts.len() - 3]) } else { None };
                    if let Some(idx) = find_table(
                        &drafts,
                        schema.map(|s| s.value.as_str()),
                        schema.is_some_and(|s| s.quote_style.is_some()),
                        &tbl_id.value,
                        tbl_id.quote_style.is_some(),
                    ) {
                        if let Some(c) = drafts[idx]
                            .columns
                            .iter_mut()
                            .find(|c| ident_eq(&c.name, c.quoted, &col_id.value, col_id.quote_style.is_some()))
                        {
                            c.comment = Some(text.clone());
                        }
                    }
                }
            }
            other => {
                let preview: String = other.to_string().chars().take(80).collect();
                unsupported.push(ErdUnsupported {
                    span: format_span(other.span(), &preview),
                    reason: "CREATE TABLE 외 구문은 ERD에 직접 반영되지 않습니다".into(),
                });
            }
        }
    }

    // 참조만 된 부모 테이블이 DDL에 없으면 자리표시 테이블로 보충한다.
    let mut fk_resolved: Vec<(usize, usize, PendingFk)> = Vec::new();
    for fk in pending_fks {
        let parent_idx = match find_table(
            &drafts,
            fk.parent_schema.as_deref(),
            fk.parent_schema_quoted,
            &fk.parent_name,
            fk.parent_quoted,
        ) {
            Some(i) => i,
            None => {
                let idx = drafts.len();
                drafts.push(TableDraft {
                    schema: fk.parent_schema.clone(),
                    schema_quoted: fk.parent_schema_quoted,
                    name: fk.parent_name.clone(),
                    quoted: fk.parent_quoted,
                    columns: Vec::new(),
                    pk: Vec::new(),
                    uniques: Vec::new(),
                    without_rowid: false,
                    strict: false,
                });
                idx
            }
        };
        fk_resolved.push((fk.child_idx, parent_idx, fk));
    }

    if drafts.is_empty() {
        return Err(CmdError::new("NoTables", "CREATE TABLE 문을 찾지 못했습니다"));
    }

    // 충돌 없는 Mermaid 엔티티 ID 부여 (ASCII 안전 + 충돌 없음 + 스키마 없음이면 원문, 아니면 T1, T2, …)
    let mut name_counts: HashMap<String, usize> = HashMap::new();
    for d in &drafts {
        *name_counts.entry(d.name.to_ascii_lowercase()).or_insert(0) += 1;
    }
    let mut used_ids: HashSet<String> = HashSet::new();
    let mut alias_seq = 0usize;
    let mut table_ids = Vec::with_capacity(drafts.len());
    for d in &drafts {
        let display_ok = d.schema.is_none()
            && is_safe_mermaid_entity_id(&d.name)
            && name_counts.get(&d.name.to_ascii_lowercase()).copied().unwrap_or(0) == 1
            && !used_ids.contains(&d.name.to_ascii_lowercase());
        let id = if display_ok {
            used_ids.insert(d.name.to_ascii_lowercase());
            d.name.clone()
        } else {
            loop {
                alias_seq += 1;
                let cand = format!("T{alias_seq}");
                if used_ids.insert(cand.to_ascii_lowercase()) {
                    break cand;
                }
            }
        };
        table_ids.push(id);
    }

    // 최종 Table 모델 구축 (방언별 nullable 반영)
    let tables: Vec<ErdTable> = drafts
        .iter()
        .enumerate()
        .map(|(i, d)| {
            let display_name = match &d.schema {
                Some(s) => format!("{s}.{}", d.name),
                None => d.name.clone(),
            };
            let columns = d
                .columns
                .iter()
                .map(|c| ErdColumn {
                    name: c.name.clone(),
                    data_type: c.data_type.clone(),
                    nullable: !is_col_not_null(d, &c.name, dialect),
                    comment: c.comment.clone(),
                })
                .collect();
            ErdTable {
                id: table_ids[i].clone(),
                schema: d.schema.clone(),
                name: d.name.clone(),
                display_name,
                quoted: d.quoted,
                columns,
                pk: d.pk.clone(),
                uniques: d.uniques.clone(),
            }
        })
        .collect();

    // 최종 Relation 모델 구축 (복합 FK = 1관계, 카디널리티 SPEC §4.7 표)
    let mut relations = Vec::with_capacity(fk_resolved.len());
    for (idx, (child_idx, parent_idx, fk)) in fk_resolved.into_iter().enumerate() {
        let child_draft = &drafts[child_idx];
        let parent_draft = &drafts[parent_idx];
        let parent_cols = if fk.parent_cols.is_empty() {
            parent_draft.pk.clone()
        } else {
            fk.parent_cols
                .iter()
                .map(|c| canonical_col_name(parent_draft, c))
                .collect()
        };
        let all_not_null = !fk.child_cols.is_empty()
            && fk.child_cols.iter().all(|c| is_col_not_null(child_draft, c, dialect));
        let unique_child = is_fk_unique(child_draft, &fk.child_cols);
        // 식별 관계(--): 자식 PK가 비어 있지 않고 FK 열 전체가 자식 PK의 부분집합일 때. 그 외 비식별 관계(..). (SPEC §4.7)
        let identifying = !fk.child_cols.is_empty()
            && !child_draft.pk.is_empty()
            && fk
                .child_cols
                .iter()
                .all(|c| child_draft.pk.iter().any(|p| p.eq_ignore_ascii_case(c)));
        let parent_card = if all_not_null { "||" } else { "|o" };
        let child_card = if unique_child { "o|" } else { "o{" };
        let line = if identifying { "--" } else { ".." };
        let cardinality = format!("{parent_card}{line}{child_card}");
        relations.push(ErdRelation {
            id: format!("R{}", idx + 1),
            child: table_ids[child_idx].clone(),
            child_cols: fk.child_cols,
            parent: table_ids[parent_idx].clone(),
            parent_cols,
            name: fk.name,
            parent_card: parent_card.to_string(),
            child_card: child_card.to_string(),
            identifying,
            cardinality,
        });
    }

    let mermaid = render_mermaid(&tables, &relations);
    Ok(ErdResult {
        dialect: dialect.as_str().to_string(),
        tables,
        relations,
        unsupported,
        mermaid,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// SPEC §10 P3b 기대값 표 검증 (완료 기준 ①~⑧)
    #[test]
    fn expectation_table_p3b_criteria_1_to_8() {
        // ① NOT NULL FK → ||--o{
        // ② nullable FK → |o--o{
        // ③ NOT NULL UNIQUE FK → ||--o|, nullable UNIQUE FK → |o--o|
        struct Case {
            label: &'static str,
            dialect: &'static str,
            ddl: &'static str,
            expected_cards: &'static [&'static str],
        }
        let cases = [
            Case {
                label: "① 일반 NOT NULL FK (PostgreSQL, 비식별) → ||..o{",
                dialect: "postgresql",
                ddl: "CREATE TABLE users (id BIGINT PRIMARY KEY);
                      CREATE TABLE orders (id BIGINT PRIMARY KEY, user_id BIGINT NOT NULL REFERENCES users(id));",
                expected_cards: &["||..o{"],
            },
            Case {
                label: "① 일반 NOT NULL FK (MySQL, 비식별) → ||..o{",
                dialect: "mysql",
                ddl: "CREATE TABLE `users` (`id` BIGINT PRIMARY KEY);
                      CREATE TABLE `orders` (`id` BIGINT PRIMARY KEY, `user_id` BIGINT NOT NULL, FOREIGN KEY (`user_id`) REFERENCES `users`(`id`));",
                expected_cards: &["||..o{"],
            },
            Case {
                label: "② 일반 nullable FK (PostgreSQL, 비식별) → |o..o{",
                dialect: "postgresql",
                ddl: "CREATE TABLE users (id BIGINT PRIMARY KEY);
                      CREATE TABLE orders (id BIGINT PRIMARY KEY, user_id BIGINT REFERENCES users(id));",
                expected_cards: &["|o..o{"],
            },
            Case {
                label: "③ NOT NULL UNIQUE 비식별 FK → ||..o|",
                dialect: "postgresql",
                ddl: "CREATE TABLE users (id BIGINT PRIMARY KEY);
                      CREATE TABLE profiles (id BIGINT PRIMARY KEY, user_id BIGINT NOT NULL UNIQUE REFERENCES users(id));",
                expected_cards: &["||..o|"],
            },
            Case {
                label: "③ nullable UNIQUE 비식별 FK → |o..o|",
                dialect: "postgresql",
                ddl: "CREATE TABLE users (id BIGINT PRIMARY KEY);
                      CREATE TABLE profiles (id BIGINT PRIMARY KEY, user_id BIGINT UNIQUE REFERENCES users(id));",
                expected_cards: &["|o..o|"],
            },
            Case {
                label: "③-PG 자식 PK 구성 식별 FK는 암묵적 NOT NULL + 실선 → ||--o|",
                dialect: "postgresql",
                ddl: "CREATE TABLE users (id INT PRIMARY KEY);
                      CREATE TABLE profiles (user_id INT PRIMARY KEY REFERENCES users(id));",
                expected_cards: &["||--o|"],
            },
            Case {
                label: "③-MySQL 자식 PK 구성 식별 FK는 암묵적 NOT NULL + 실선 → ||--o|",
                dialect: "mysql",
                ddl: "CREATE TABLE users (id INT PRIMARY KEY);
                      CREATE TABLE profiles (user_id INT PRIMARY KEY, FOREIGN KEY (user_id) REFERENCES users(id));",
                expected_cards: &["||--o|"],
            },
            Case {
                label: "③-SQLite 일반 테이블 INT PRIMARY KEY(NOT NULL 없음)는 NULL 허용 + 실선 → |o--o|",
                dialect: "sqlite",
                ddl: "CREATE TABLE users (id INTEGER PRIMARY KEY);
                      CREATE TABLE profiles (user_id INT PRIMARY KEY REFERENCES users(id));",
                expected_cards: &["|o--o|"],
            },
            Case {
                label: "③-SQLite INTEGER PRIMARY KEY (rowid 별칭)는 NOT NULL + 실선 → ||--o|",
                dialect: "sqlite",
                ddl: "CREATE TABLE users (id INTEGER PRIMARY KEY);
                      CREATE TABLE profiles (user_id INTEGER PRIMARY KEY REFERENCES users(id));",
                expected_cards: &["||--o|"],
            },
            Case {
                label: "③-SQLite PK NOT NULL 명시 → ||--o|",
                dialect: "sqlite",
                ddl: "CREATE TABLE users (id INTEGER PRIMARY KEY);
                      CREATE TABLE profiles (user_id INT PRIMARY KEY NOT NULL REFERENCES users(id));",
                expected_cards: &["||--o|"],
            },
            Case {
                label: "③-SQLite WITHOUT ROWID PK → ||--o|",
                dialect: "sqlite",
                ddl: "CREATE TABLE users (id INTEGER PRIMARY KEY);
                      CREATE TABLE profiles (user_id INT PRIMARY KEY REFERENCES users(id)) WITHOUT ROWID;",
                expected_cards: &["||--o|"],
            },
            Case {
                label: "③-SQLite STRICT 테이블 PK는 NOT NULL → ||--o|",
                dialect: "sqlite",
                ddl: "CREATE TABLE users (id INTEGER PRIMARY KEY) STRICT;
                      CREATE TABLE profiles (user_id INT PRIMARY KEY REFERENCES users(id)) STRICT;",
                expected_cards: &["||--o|"],
            },
            Case {
                label: "③-식별 1:N (자식 복합 PK가 FK를 포함) → ||--o{",
                dialect: "postgresql",
                ddl: "CREATE TABLE orders (id BIGINT PRIMARY KEY);
                      CREATE TABLE order_items (order_id BIGINT REFERENCES orders(id), seq INT, PRIMARY KEY (order_id, seq));",
                expected_cards: &["||--o{"],
            },
            Case {
                label: "④ 복합 FK 1관계 (둘 다 NOT NULL, 비유일, 비식별) → ||..o{",
                dialect: "postgresql",
                ddl: "CREATE TABLE members (org_id BIGINT, user_id BIGINT, PRIMARY KEY (org_id, user_id));
                      CREATE TABLE tasks (id BIGINT PRIMARY KEY, org_id BIGINT NOT NULL, user_id BIGINT NOT NULL,
                        FOREIGN KEY (org_id, user_id) REFERENCES members(org_id, user_id));",
                expected_cards: &["||..o{"],
            },
            Case {
                label: "④ 복합 FK 1관계 (하나 nullable + 복합 UNIQUE, 비식별) → |o..o|",
                dialect: "postgresql",
                ddl: "CREATE TABLE members (org_id BIGINT, user_id BIGINT, PRIMARY KEY (org_id, user_id));
                      CREATE TABLE badges (id BIGINT PRIMARY KEY, org_id BIGINT NOT NULL, user_id BIGINT,
                        UNIQUE (org_id, user_id),
                        FOREIGN KEY (org_id, user_id) REFERENCES members(org_id, user_id));",
                expected_cards: &["|o..o|"],
            },
            Case {
                label: "④ 복합 FK 진부분집합 유일 키(a만 UNIQUE NOT NULL) → ||..o|",
                dialect: "postgresql",
                ddl: "CREATE TABLE pairs (a BIGINT, b BIGINT, PRIMARY KEY (a, b));
                      CREATE TABLE child_one (id BIGINT PRIMARY KEY, a BIGINT NOT NULL UNIQUE, b BIGINT NOT NULL,
                        FOREIGN KEY (a, b) REFERENCES pairs(a, b));",
                expected_cards: &["||..o|"],
            },
            Case {
                label: "⑤ 자기참조 FK (비식별) → |o..o{",
                dialect: "postgresql",
                ddl: "CREATE TABLE comments (id BIGINT PRIMARY KEY, parent_id BIGINT REFERENCES comments(id), body TEXT);",
                expected_cards: &["|o..o{"],
            },
            Case {
                label: "⑥ 같은 두 테이블 사이 FK 2개 (비식별)",
                dialect: "postgresql",
                ddl: "CREATE TABLE users (id BIGINT PRIMARY KEY);
                      CREATE TABLE messages (
                        id BIGINT PRIMARY KEY,
                        sender_id BIGINT NOT NULL REFERENCES users(id),
                        receiver_id BIGINT REFERENCES users(id)
                      );",
                expected_cards: &["||..o{", "|o..o{"],
            },
        ];

        for c in cases {
            let res = convert_ddl(c.ddl, Some(c.dialect)).unwrap_or_else(|e| panic!("{}: {e:?}", c.label));
            let got: Vec<&str> = res.relations.iter().map(|r| r.cardinality.as_str()).collect();
            assert_eq!(got, c.expected_cards, "사례 실패: {}\nmermaid:\n{}", c.label, res.mermaid);
        }
    }

    #[test]
    fn composite_fk_keeps_single_relation_and_both_columns() {
        let ddl = "
            CREATE TABLE members (org_id BIGINT, user_id BIGINT, PRIMARY KEY (org_id, user_id));
            CREATE TABLE assignments (
                id BIGINT PRIMARY KEY,
                org_id BIGINT NOT NULL,
                user_id BIGINT NOT NULL,
                CONSTRAINT fk_member FOREIGN KEY (org_id, user_id) REFERENCES members(org_id, user_id)
            );
        ";
        let res = convert_ddl(ddl, Some("postgresql")).unwrap();
        assert_eq!(res.relations.len(), 1, "복합 FK는 관계 1개여야 함");
        let r = &res.relations[0];
        assert_eq!(r.child_cols, vec!["org_id", "user_id"]);
        assert_eq!(r.parent_cols, vec!["org_id", "user_id"]);
        assert_eq!(r.name.as_deref(), Some("fk_member"));
        assert!(!r.identifying);
        assert_eq!(r.cardinality, "||..o{");
    }

    #[test]
    fn self_reference_and_two_fks_between_same_tables() {
        let ddl = "
            CREATE TABLE users (id BIGINT PRIMARY KEY);
            CREATE TABLE comments (
                id BIGINT PRIMARY KEY,
                parent_id BIGINT REFERENCES comments(id),
                author_id BIGINT NOT NULL REFERENCES users(id),
                reviewer_id BIGINT REFERENCES users(id)
            );
        ";
        let res = convert_ddl(ddl, Some("postgresql")).unwrap();
        assert_eq!(res.relations.len(), 3);
        let self_rel = res.relations.iter().find(|r| r.child == r.parent).expect("자기참조 관계");
        assert_eq!(self_rel.parent, "comments");
        assert_eq!(self_rel.cardinality, "|o..o{");
        let user_rels: Vec<_> = res.relations.iter().filter(|r| r.parent == "users" && r.child == "comments").collect();
        assert_eq!(user_rels.len(), 2, "같은 두 테이블 사이 FK 2개 모두 유지");
        assert_ne!(user_rels[0].id, user_rels[1].id);
        assert_eq!(user_rels[0].cardinality, "||..o{");
        assert_eq!(user_rels[1].cardinality, "|o..o{");
    }

    #[test]
    fn preserves_korean_and_quoted_identifiers_with_safe_mermaid_aliases() {
        let ddl = r#"
            CREATE TABLE "공공"."사용자" (
                "사용자_id" BIGINT PRIMARY KEY,
                "이메일" VARCHAR(255) NOT NULL UNIQUE
            );
            CREATE TABLE "Order Items" (
                "주문번호" BIGINT PRIMARY KEY,
                "사용자_id" BIGINT NOT NULL REFERENCES "공공"."사용자"("사용자_id"),
                "금액" NUMERIC(12, 2) NOT NULL
            );
        "#;
        let res = convert_ddl(ddl, Some("postgresql")).unwrap();
        assert_eq!(res.tables.len(), 2);
        let t0 = &res.tables[0];
        let t1 = &res.tables[1];
        assert_eq!(t0.schema.as_deref(), Some("공공"));
        assert_eq!(t0.name, "사용자");
        assert_eq!(t0.display_name, "공공.사용자");
        assert!(t0.quoted);
        assert_eq!(t0.id, "T1");
        assert_eq!(t1.name, "Order Items");
        assert_eq!(t1.id, "T2");
        assert_eq!(t1.columns[0].name, "주문번호");
        assert!(res.mermaid.contains("T1[\"공공.사용자\"] {"), "{}", res.mermaid);
        assert!(res.mermaid.contains("T2[\"Order Items\"] {"), "{}", res.mermaid);
        assert!(res.mermaid.contains("T1 ||..o{ T2 : \"사용자_id\""), "{}", res.mermaid);
        assert!(res.mermaid.contains("NUMERIC(12,2) 금액"), "{}", res.mermaid);
        assert_eq!(t1.columns[2].data_type, "NUMERIC(12,2)", "모델에 쉼표 포함 SQL 타입 보존");
    }

    #[test]
    fn records_unsupported_statements_and_clauses_without_dropping_valid_tables() {
        let ddl = "
            CREATE TABLE products (
                id BIGINT PRIMARY KEY,
                price INT NOT NULL CHECK (price > 0)
            );
            CREATE VIEW active_products AS SELECT * FROM products;
            THIS IS NOT VALID SQL SYNTAX AT ALL;
            CREATE TABLE orders (
                id BIGINT PRIMARY KEY,
                product_id BIGINT NOT NULL REFERENCES products(id)
            );
        ";
        let res = convert_ddl(ddl, Some("postgresql")).unwrap();
        assert_eq!(res.tables.len(), 2, "미지원 구문이 섞여도 유효한 CREATE TABLE은 모두 추출");
        assert_eq!(res.relations.len(), 1);
        assert!(
            res.unsupported.len() >= 3,
            "CHECK·CREATE VIEW·파싱 실패 구문이 모두 unsupported에 기록되어야 함: {:?}",
            res.unsupported
        );
    }

    #[test]
    fn supports_alter_table_fk_unique_index_and_column_comments() {
        let ddl = "
            CREATE TABLE users (id BIGINT PRIMARY KEY);
            CREATE TABLE profiles (id BIGINT PRIMARY KEY, user_id BIGINT NOT NULL);
            ALTER TABLE profiles ADD CONSTRAINT fk_prof_user FOREIGN KEY (user_id) REFERENCES users(id);
            CREATE UNIQUE INDEX idx_prof_user ON profiles (user_id);
            COMMENT ON COLUMN profiles.user_id IS '사용자 식별자';
        ";
        let res = convert_ddl(ddl, Some("postgresql")).unwrap();
        assert_eq!(res.relations.len(), 1);
        assert_eq!(res.relations[0].cardinality, "||..o|", "CREATE UNIQUE INDEX가 카디널리티에 반영되어야 함");
        assert_eq!(res.tables[1].columns[1].comment.as_deref(), Some("사용자 식별자"));
    }

    #[test]
    fn partial_unique_index_does_not_force_one_to_one() {
        let ddl = "
            CREATE TABLE users (id BIGINT PRIMARY KEY);
            CREATE TABLE tokens (id BIGINT PRIMARY KEY, user_id BIGINT NOT NULL REFERENCES users(id), active BOOLEAN);
            CREATE UNIQUE INDEX idx_active_token ON tokens (user_id) WHERE active = true;
        ";
        let res = convert_ddl(ddl, Some("postgresql")).unwrap();
        assert_eq!(res.relations[0].cardinality, "||..o{");
        assert!(!res.unsupported.is_empty());
    }

    #[test]
    fn auto_dialect_detects_sqlite_strict_and_preserves_comma_types() {
        let ddl = "
            CREATE TABLE accounts (id INTEGER PRIMARY KEY, balance NUMERIC(10, 2) NOT NULL) STRICT;
            CREATE TABLE ledger (account_id INT PRIMARY KEY REFERENCES accounts(id)) STRICT;
        ";
        let res = convert_ddl(ddl, None).unwrap();
        assert_eq!(res.dialect, "sqlite");
        assert_eq!(res.relations[0].cardinality, "||--o|");
        assert!(res.relations[0].identifying);
        assert_eq!(res.tables[0].columns[1].data_type, "NUMERIC(10,2)");
        assert!(res.mermaid.contains("NUMERIC(10,2) balance"));
    }
}
