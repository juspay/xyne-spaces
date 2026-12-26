//! End-to-end routing scenarios for the IVM engine — the assertable version
//! of the demo in `src/main.rs`.

use std::cell::RefCell;
use std::collections::HashMap;

use std::rc::Rc;
use std::sync::Arc;
use streamgres::ivm::{Delta, PageSpec, SingleTableIVM, SubId};
use streamgres::model::*;
use streamgres::sync::{Local, MemoryStorage};

/// The single-table engine under the synchronous driver, over in-process
/// storage: registration and routing keep the engine's own call shape,
/// every storage read landed inline.
type Ivm = Local<SingleTableIVM, MemoryStorage>;

/// Builds the standard five-column test table (`id` pkey, plus `status`,
/// `priority`, `assigned_to`, `points`) under the given name.
fn table(name: &str) -> DbTable {
    DbTable::new(
        name,
        ["id"],
        vec![
            DbColumn::new("id", ValueType::Int),
            DbColumn::new("status", ValueType::String),
            DbColumn::new("priority", ValueType::String),
            DbColumn::new("assigned_to", ValueType::String),
            DbColumn::new("points", ValueType::Int),
        ],
    )
}

/// Wraps a filter into a [`SingleTableReadQuery`] on `table`, ordered by `id` ASC with
/// a limit of 100.
fn query(table: &DbTable, filter: Where) -> SingleTableReadQuery {
    SingleTableReadQuery::new(
        table.name.clone(),
        filter,
        OrderBy::new("id", Order::ASC),
        100,
    )
}

/// Builds the single-column primary-key map `{"id": id}`.
fn pkey(id: i64) -> HashMap<ColumnName, Value> {
    HashMap::from([("id".into(), Value::Int(id))])
}

/// Collects `(column, value)` pairs plus the `id` primary key into a full
/// row image — records must carry every column, pkey included.
fn full_row(id: i64, pairs: &[(&str, Value)]) -> DataFrameRow {
    let mut data: HashMap<ColumnName, Value> = pairs
        .iter()
        .map(|(col, val)| ((*col).into(), val.clone()))
        .collect();
    data.insert("id".into(), Value::Int(id));
    DataFrameRow::from(data)
}

/// Builds an INSERT [`WriteQuery`] for row `id` with the given column data.
fn insert(table: &DbTable, id: i64, pairs: &[(&str, Value)]) -> WriteQuery {
    WriteQuery::INSERT(InsertQuery {
        table: table.name.clone(),
        pkey_value: DataFrameKey::new(pkey(id)),
        record: full_row(id, pairs),
    })
}

/// Builds an UPDATE [`WriteQuery`] carrying the full new row image for `id`.
fn update(table: &DbTable, id: i64, pairs: &[(&str, Value)]) -> WriteQuery {
    WriteQuery::UPDATE(UpdateQuery {
        table: table.name.clone(),
        pkey_value: DataFrameKey::new(pkey(id)),
        record: full_row(id, pairs),
    })
}

/// Builds a DELETE [`WriteQuery`] for row `id`.
fn delete(table: &DbTable, id: i64) -> WriteQuery {
    WriteQuery::DELETE(DeleteQuery {
        table: table.name.clone(),
        pkey_value: DataFrameKey::new(pkey(id)),
    })
}

/// The standard fixture: four distinct-condition subscriptions plus a
/// full-table one, on `tickets`.
fn standard_ivm(tickets: &DbTable) -> (Ivm, Names) {
    let mut ivm = Local::new(SingleTableIVM::new(), Rc::new(MemoryStorage::new()));
    let names = Names::default();
    names.register(
        &mut ivm,
        "q-open",
        query(
            tickets,
            Where::condition("status", ComparisonOperator::EQ, "OPEN"),
        ),
    );
    names.register(
        &mut ivm,
        "q-mine-active",
        query(
            tickets,
            Where::AND(vec![
                Where::condition("assigned_to", ComparisonOperator::EQ, "aniket"),
                Where::condition("status", ComparisonOperator::NEQ, "DONE"),
            ]),
        ),
    );
    names.register(
        &mut ivm,
        "q-hot",
        query(
            tickets,
            Where::condition(
                "priority",
                ComparisonOperator::IN,
                Value::List(vec!["HIGH".into(), "URGENT".into()]),
            ),
        ),
    );
    names.register(
        &mut ivm,
        "q-big",
        query(
            tickets,
            Where::condition("points", ComparisonOperator::GTE, 8),
        ),
    );
    names.register(&mut ivm, "q-all", query(tickets, Where::AND(vec![])));
    (ivm, names)
}

/// The canonical row: OPEN, LOW priority, assigned to aniket, 3 points —
/// matches `q-open`, `q-mine-active`, and `q-all` of the standard fixture.
fn open_ticket_row() -> Vec<(&'static str, Value)> {
    vec![
        ("status", "OPEN".into()),
        ("priority", "LOW".into()),
        ("assigned_to", "aniket".into()),
        ("points", 3.into()),
    ]
}

/// Test-side directory from readable names to the engine's subscription
/// ids and back: the role the transport layer plays in production. Every
/// subscription is on its own: the engine knows nothing of clients.
#[derive(Default)]
struct Names {
    ids: RefCell<HashMap<String, SubId>>,
    names: RefCell<HashMap<SubId, String>>,
}

impl Names {
    /// Register `query` under `name`, returning
    /// its snapshot as bare operations.
    fn register(
        &self,
        ivm: &mut Ivm,
        name: impl Into<String>,
        query: SingleTableReadQuery,
    ) -> Vec<DataFrameOperation> {
        let name = name.into();
        let (id, updates) = ivm.register_query(query);
        self.ids.borrow_mut().insert(name.clone(), id);
        self.names.borrow_mut().insert(id, name);
        updates.into_iter().map(|update| update.op).collect()
    }

    /// The engine id registered under `name`.
    fn id(&self, name: &str) -> SubId {
        self.ids.borrow()[name]
    }

    /// The name registered for `id`.
    fn name(&self, id: SubId) -> String {
        self.names.borrow()[&id].clone()
    }

    /// The impacted subscriptions of an update batch by name, deduplicated
    /// and sorted.
    fn impacted(&self, ops: &[Delta]) -> Vec<String> {
        let mut out: Vec<String> = Vec::new();
        for target in ops.iter().flat_map(|update| update.targets()) {
            let name = self.name(target.sub);
            if !out.contains(&name) {
                out.push(name);
            }
        }
        out.sort();
        out
    }

    /// Whether an update names subscription `name`.
    fn targets(&self, update: &Delta, name: &str) -> bool {
        update.targets().any(|target| target.sub == self.id(name))
    }

    /// The names of `ids`, sorted.
    fn names_of(&self, ids: &[SubId]) -> Vec<String> {
        let mut out: Vec<String> = ids.iter().map(|id| self.name(*id)).collect();
        out.sort();
        out
    }
}

/// `IS NULL` and `IS NOT NULL` route through the column index: a `NULL`
/// `assigned_to` reaches the null test alone (a `!=` on the column stays
/// false for it, as SQL says), setting the column moves the row to the
/// other test in one step, and clearing it moves it back; a `NULL` row
/// already in storage is served to the null test at registration.
#[test]
fn null_tests_route_through_the_index() {
    let tickets = table("tickets");
    let storage = Rc::new(MemoryStorage::new());
    let mut ivm = Local::new(SingleTableIVM::new(), storage.clone());
    let names = Names::default();
    let mut unassigned = open_ticket_row();
    unassigned[2] = ("assigned_to", Value::Null);
    storage.apply(&insert(&tickets, 9, &unassigned));

    let snapshot = names.register(
        &mut ivm,
        "q-unassigned",
        query(&tickets, Where::is_null("assigned_to")),
    );
    assert_eq!(snapshot.len(), 1, "the stored NULL row is served");
    names.register(
        &mut ivm,
        "q-assigned",
        query(&tickets, Where::is_not_null("assigned_to")),
    );
    names.register(
        &mut ivm,
        "q-not-bob",
        query(
            &tickets,
            Where::condition("assigned_to", ComparisonOperator::NEQ, "bob"),
        ),
    );

    let ops = ivm.incremental_update(&insert(&tickets, 1, &unassigned));
    assert_eq!(names.impacted(&ops), ["q-unassigned"]);

    let ops = ivm.incremental_update(&update(&tickets, 1, &open_ticket_row()));
    assert_eq!(
        names.impacted(&ops),
        ["q-assigned", "q-not-bob", "q-unassigned"]
    );
    assert!(
        ops.iter()
            .any(|update| names.targets(update, "q-unassigned")
                && matches!(update.op, DataFrameOperation::Delete(..)))
    );
    assert!(ops.iter().any(|update| names.targets(update, "q-assigned")
        && matches!(update.op, DataFrameOperation::Add(..))));

    let ops = ivm.incremental_update(&update(&tickets, 1, &unassigned));
    assert_eq!(
        names.impacted(&ops),
        ["q-assigned", "q-not-bob", "q-unassigned"]
    );
    assert!(
        ops.iter()
            .any(|update| names.targets(update, "q-unassigned")
                && matches!(update.op, DataFrameOperation::Add(..)))
    );
    assert!(ops.iter().any(|update| names.targets(update, "q-not-bob")
        && matches!(update.op, DataFrameOperation::Delete(..))));
    assert_eq!(
        ivm.engine().stats().conditions_evaluated,
        4,
        "a NULL probe yields the null test alone, a value probe the two negations: no scan"
    );
}

/// An insert produces `Add`s only for the subscriptions whose filters the
/// row satisfies; non-matching frames stay empty.
#[test]
fn insert_routes_to_matching_queries_only() {
    let tickets = table("tickets");
    let (mut ivm, names) = standard_ivm(&tickets);

    let ops = ivm.incremental_update(&insert(&tickets, 1, &open_ticket_row()));

    assert_eq!(
        names.impacted(&ops),
        vec!["q-all", "q-mine-active", "q-open"]
    );
    assert!(
        ops.iter()
            .all(|update| matches!(update.op, DataFrameOperation::Add(..)))
    );
    assert!(ops.iter().all(|update| update.table == "tickets"));
    assert_eq!(ivm.engine().rows_for(names.id("q-open")).unwrap().len(), 1);
    assert_eq!(ivm.engine().rows_for(names.id("q-hot")).unwrap().len(), 0);
}

/// A disjunct that only partially matches never fires: `status != 'DONE'`
/// (a conjunct of q-mine-active's single disjunct) matches the inserted row
/// and bumps the counter to 1 of 2, but the other conjunct
/// (`assigned_to = 'aniket'`) never matches — so q-mine-active is not
/// impacted, and increments outnumber fires in the stats.
#[test]
fn partial_disjunct_does_not_fire() {
    let tickets = table("tickets");
    let (mut ivm, names) = standard_ivm(&tickets);

    let ops = ivm.incremental_update(&insert(
        &tickets,
        2,
        &[
            ("status", "TODO".into()),
            ("priority", "URGENT".into()),
            ("assigned_to", "vipul".into()),
            ("points", 9.into()),
        ],
    ));

    assert_eq!(names.impacted(&ops), vec!["q-all", "q-big", "q-hot"]);
    assert!(ivm.engine().stats().disjunct_increments > ivm.engine().stats().disjuncts_fired);
}

/// An update that stops a held row from matching emits `Delete` — carrying
/// the removed image — for the subscriptions it leaves; the row still
/// matching the unfiltered subscription (`q-all`) is replaced in place,
/// which reaches its client as the one `Add` with the new image.
#[test]
fn update_moves_row_out_with_delete() {
    let tickets = table("tickets");
    let (mut ivm, names) = standard_ivm(&tickets);
    ivm.incremental_update(&insert(&tickets, 1, &open_ticket_row()));

    let mut done_row = open_ticket_row();
    done_row[0] = ("status", "DONE".into());
    let ops = ivm.incremental_update(&update(&tickets, 1, &done_row));

    assert_eq!(
        names.impacted(&ops),
        vec!["q-all", "q-mine-active", "q-open"]
    );
    let ops_for = |uuid: &str| -> Vec<&DataFrameOperation> {
        ops.iter()
            .filter(|update| names.targets(update, uuid))
            .map(|update| &update.op)
            .collect()
    };
    let q_open = ops_for("q-open");
    let [DataFrameOperation::Delete(_, removed)] = q_open.as_slice() else {
        panic!("q-open expects exactly one Delete, got {q_open:?}");
    };
    assert_eq!(removed.data["status"], Value::String("OPEN".into()));
    assert!(matches!(
        ops_for("q-mine-active").as_slice(),
        [DataFrameOperation::Delete(..)]
    ));
    let q_all = ops_for("q-all");
    let [DataFrameOperation::Add(_, new)] = q_all.as_slice() else {
        panic!("q-all expects the one Add of an in-place change, got {q_all:?}");
    };
    assert_eq!(new.data["status"], Value::String("DONE".into()));

    assert_eq!(ivm.engine().rows_for(names.id("q-open")).unwrap().len(), 0);
    assert_eq!(ivm.engine().rows_for(names.id("q-all")).unwrap().len(), 1);
}

/// An update whose row keeps matching replaces the stored row's data in
/// the shared frame rather than duplicating or dropping it, and the row's
/// subscriber tags name exactly the subscriptions holding it.
#[test]
fn update_refreshes_row_in_place_with_new_data() {
    let tickets = table("tickets");
    let (mut ivm, names) = standard_ivm(&tickets);
    ivm.incremental_update(&insert(&tickets, 1, &open_ticket_row()));

    let mut renamed = open_ticket_row();
    renamed[3] = ("points", 4.into());
    ivm.incremental_update(&update(&tickets, 1, &renamed));

    let rows = ivm.engine().rows_for(names.id("q-open")).unwrap();
    let key = DataFrameKey::new(pkey(1));
    assert_eq!(rows[&key].data["points"], Value::Int(4));
    assert_eq!(
        names.names_of(&ivm.engine().holders_of(&TableName::from("tickets"), &key)),
        vec!["q-all", "q-mine-active", "q-open"]
    );
}

/// A delete emits `Delete` only to the subscriptions actually holding the
/// row; deleting an unknown row impacts nothing.
#[test]
fn delete_reaches_only_queries_holding_the_row() {
    let tickets = table("tickets");
    let (mut ivm, names) = standard_ivm(&tickets);
    ivm.incremental_update(&insert(&tickets, 1, &open_ticket_row()));

    let ops = ivm.incremental_update(&delete(&tickets, 1));

    assert_eq!(
        names.impacted(&ops),
        vec!["q-all", "q-mine-active", "q-open"]
    );
    assert!(
        ops.iter()
            .all(|update| matches!(update.op, DataFrameOperation::Delete(..)))
    );
    assert!(ivm.engine().rows_for(names.id("q-all")).unwrap().is_empty());

    let ops = ivm.incremental_update(&delete(&tickets, 99));
    assert!(ops.is_empty());
}

/// A `WHERE TRUE` subscription (empty AND) is impacted by every write on
/// its table, regardless of row contents.
#[test]
fn conditionless_query_sees_every_write_on_its_table() {
    let tickets = table("tickets");
    let (mut ivm, names) = standard_ivm(&tickets);

    for id in 1..=3 {
        let ops = ivm.incremental_update(&insert(
            &tickets,
            id,
            &[("status", "WHATEVER".into()), ("points", id.into())],
        ));
        assert!(names.impacted(&ops).iter().any(|name| name == "q-all"));
    }
    assert_eq!(ivm.engine().rows_for(names.id("q-all")).unwrap().len(), 3);
}

/// `status = 'NOPE' OR TRUE` is always true, but its only leaf condition
/// does not match the inserted row, so the reverse index alone cannot find
/// the subscription — the vacuous-satisfiability path must route it.
#[test]
fn vacuously_true_filter_is_found_even_when_its_leaf_fails() {
    let tickets = table("tickets");
    let mut ivm = Local::new(SingleTableIVM::new(), Rc::new(MemoryStorage::new()));
    let names = Names::default();
    names.register(
        &mut ivm,
        "q-weird",
        query(
            &tickets,
            Where::OR(vec![
                Where::condition("status", ComparisonOperator::EQ, "NOPE"),
                Where::AND(vec![]),
            ]),
        ),
    );

    let ops = ivm.incremental_update(&insert(&tickets, 1, &open_ticket_row()));
    assert_eq!(names.impacted(&ops), vec!["q-weird"]);
}

/// Routing is table-scoped: a `tickets` write, even one whose row matches
/// the calls subscription's condition textually, must not reach the
/// subscription registered on `calls`.
#[test]
fn writes_on_other_tables_are_isolated() {
    let tickets = table("tickets");
    let calls = table("calls");
    let (mut ivm, names) = standard_ivm(&tickets);
    names.register(
        &mut ivm,
        "q-calls-active",
        query(
            &calls,
            Where::condition("status", ComparisonOperator::EQ, "ACTIVE"),
        ),
    );

    let ops = ivm.incremental_update(&insert(&calls, 1, &[("status", "ACTIVE".into())]));
    assert_eq!(names.impacted(&ops), vec!["q-calls-active"]);

    let ops = ivm.incremental_update(&insert(&tickets, 1, &[("status", "ACTIVE".into())]));
    assert!(
        !names
            .impacted(&ops)
            .iter()
            .any(|name| name == "q-calls-active")
    );
}

/// The read-only probe and the mutating path agree: `search_impacted_queries`
/// returns exactly the uuids that `incremental_update` then emits ops for.
#[test]
fn search_impacted_queries_matches_incremental_update_routing() {
    let tickets = table("tickets");
    let (mut ivm, names) = standard_ivm(&tickets);

    let write = insert(&tickets, 1, &open_ticket_row());
    let found = ivm.engine_mut().search_impacted_queries(&write);
    let ops = ivm.incremental_update(&write);

    assert_eq!(names.names_of(&found), names.impacted(&ops));
}

/// Subscriptions sharing an identical disjunct shape share one counter, so
/// both are routed by a single condition evaluation — one probe, full
/// fan-out — and the row later moves out of both subscriptions
/// consistently.
#[test]
fn duplicate_condition_routes_to_every_subscriber() {
    let tickets = table("tickets");
    let (mut ivm, names) = standard_ivm(&tickets);
    names.register(
        &mut ivm,
        "q-open-dup",
        query(
            &tickets,
            Where::condition("status", ComparisonOperator::EQ, "OPEN"),
        ),
    );

    let ops = ivm.incremental_update(&insert(&tickets, 1, &open_ticket_row()));
    let found = names.impacted(&ops);
    assert!(found.iter().any(|name| name == "q-open"));
    assert!(found.iter().any(|name| name == "q-open-dup"));

    let mut done_row = open_ticket_row();
    done_row[0] = ("status", "DONE".into());
    let ops = ivm.incremental_update(&update(&tickets, 1, &done_row));
    let found = names.impacted(&ops);
    assert!(found.iter().any(|name| name == "q-open"));
    assert!(found.iter().any(|name| name == "q-open-dup"));
}

/// A filter with OR across ANDs routes through whichever disjunct matches.
/// Filter: `(status = 'OPEN' AND priority = 'LOW') OR points >= 8`. Row 1:
/// the second disjunct fires (points) while the first stays partial (wrong
/// priority). Row 2: the first disjunct fires, the second does not. Row 3:
/// neither fires.
#[test]
fn or_of_ands_routes_by_either_disjunct() {
    let tickets = table("tickets");
    let mut ivm = Local::new(SingleTableIVM::new(), Rc::new(MemoryStorage::new()));
    let names = Names::default();
    names.register(
        &mut ivm,
        "q-either",
        query(
            &tickets,
            Where::OR(vec![
                Where::AND(vec![
                    Where::condition("status", ComparisonOperator::EQ, "OPEN"),
                    Where::condition("priority", ComparisonOperator::EQ, "LOW"),
                ]),
                Where::condition("points", ComparisonOperator::GTE, 8),
            ]),
        ),
    );

    let ops = ivm.incremental_update(&insert(
        &tickets,
        1,
        &[
            ("status", "OPEN".into()),
            ("priority", "HIGH".into()),
            ("points", 9.into()),
        ],
    ));
    assert_eq!(names.impacted(&ops), vec!["q-either"]);

    let ops = ivm.incremental_update(&insert(
        &tickets,
        2,
        &[
            ("status", "OPEN".into()),
            ("priority", "LOW".into()),
            ("points", 1.into()),
        ],
    ));
    assert_eq!(names.impacted(&ops), vec!["q-either"]);

    let ops = ivm.incremental_update(&insert(
        &tickets,
        3,
        &[
            ("status", "DONE".into()),
            ("priority", "LOW".into()),
            ("points", 1.into()),
        ],
    ));
    assert!(ops.is_empty());
}

/// `WHERE FALSE` normalizes to zero disjuncts: nothing to fire, ever.
#[test]
fn where_false_never_matches() {
    let tickets = table("tickets");
    let mut ivm = Local::new(SingleTableIVM::new(), Rc::new(MemoryStorage::new()));
    let names = Names::default();
    names.register(&mut ivm, "q-never", query(&tickets, Where::OR(vec![])));

    let ops = ivm.incremental_update(&insert(&tickets, 1, &open_ticket_row()));
    assert!(ops.is_empty());
    assert!(
        ivm.engine()
            .rows_for(names.id("q-never"))
            .unwrap()
            .is_empty()
    );
}

/// A subscription whose query changes is unregistered and registered anew
/// (ids are engine-issued, so a changed query is a new subscription); the
/// old routing must go entirely — a stale condition link would corrupt the
/// new query's disjunct counters, since firing is exact counting. Swapping
/// the status filter for a points filter starts from an empty frame, the
/// old condition no longer routes here, and the new one does; the final
/// unregister removes the subscription entirely.
#[test]
fn reregistration_replaces_routing_and_unregister_removes_it() {
    let tickets = table("tickets");
    let mut ivm = Local::new(SingleTableIVM::new(), Rc::new(MemoryStorage::new()));
    let names = Names::default();
    names.register(
        &mut ivm,
        "q",
        query(
            &tickets,
            Where::condition("status", ComparisonOperator::EQ, "OPEN"),
        ),
    );
    ivm.incremental_update(&insert(&tickets, 1, &open_ticket_row()));
    assert_eq!(ivm.engine().rows_for(names.id("q")).unwrap().len(), 1);

    ivm.unregister_query(names.id("q"));
    names.register(
        &mut ivm,
        "q",
        query(
            &tickets,
            Where::condition("points", ComparisonOperator::GTE, 8),
        ),
    );
    assert!(ivm.engine().rows_for(names.id("q")).unwrap().is_empty());

    let ops = ivm.incremental_update(&insert(&tickets, 2, &open_ticket_row()));
    assert!(ops.is_empty(), "an OPEN low-points row no longer matches");

    let mut big = open_ticket_row();
    big[3] = ("points", 9.into());
    let ops = ivm.incremental_update(&insert(&tickets, 3, &big));
    assert_eq!(names.impacted(&ops), vec!["q"]);

    ivm.unregister_query(names.id("q"));
    assert!(ivm.engine().rows_for(names.id("q")).is_none());
    let ops = ivm.incremental_update(&insert(&tickets, 4, &big));
    assert!(ops.is_empty());
}

/// Interleaved writes across tables keep their counting state fully
/// independent — the invariant that will make table-sharded parallelism
/// safe: two tables carrying the textually identical two-condition filter
/// get separate counters, a partial bump left behind on one table must not
/// leak into the other, and the stale count must be discarded (not resumed)
/// when its own table is written again with the other half of the filter.
#[test]
fn interleaved_writes_across_tables_keep_counters_independent() {
    let tickets = table("tickets");
    let calls = table("calls");
    let filter = || {
        Where::AND(vec![
            Where::condition("status", ComparisonOperator::EQ, "OPEN"),
            Where::condition("points", ComparisonOperator::GTE, 5),
        ])
    };
    let mut ivm = Local::new(SingleTableIVM::new(), Rc::new(MemoryStorage::new()));
    let names = Names::default();
    names.register(&mut ivm, "q-tickets", query(&tickets, filter()));
    names.register(&mut ivm, "q-calls", query(&calls, filter()));

    let ops = ivm.incremental_update(&insert(
        &tickets,
        1,
        &[("status", "OPEN".into()), ("points", 1.into())],
    ));
    assert!(ops.is_empty(), "tickets counter stays partial at 1 of 2");

    let ops = ivm.incremental_update(&insert(
        &calls,
        1,
        &[("status", "OPEN".into()), ("points", 9.into())],
    ));
    assert_eq!(names.impacted(&ops), vec!["q-calls"]);

    let ops = ivm.incremental_update(&insert(
        &tickets,
        2,
        &[("status", "DONE".into()), ("points", 9.into())],
    ));
    assert!(
        ops.is_empty(),
        "the stale 1-of-2 from write one must not combine with this write's other half"
    );

    let ops = ivm.incremental_update(&insert(
        &tickets,
        3,
        &[("status", "OPEN".into()), ("points", 9.into())],
    ));
    assert_eq!(names.impacted(&ops), vec!["q-tickets"]);
}

/// Two subscriptions with the same filter share one disjunct counter;
/// unregistering one must leave the counter firing for the survivor, and
/// unregistering the survivor must silence it entirely.
#[test]
fn shared_counter_survives_partial_unregistration() {
    let tickets = table("tickets");
    let mut ivm = Local::new(SingleTableIVM::new(), Rc::new(MemoryStorage::new()));
    let names = Names::default();
    let filter = Where::condition("status", ComparisonOperator::EQ, "OPEN");
    names.register(&mut ivm, "q-a", query(&tickets, filter.clone()));
    names.register(&mut ivm, "q-b", query(&tickets, filter));

    let ops = ivm.incremental_update(&insert(&tickets, 1, &open_ticket_row()));
    assert_eq!(names.impacted(&ops), vec!["q-a", "q-b"]);

    ivm.unregister_query(names.id("q-a"));
    let ops = ivm.incremental_update(&insert(&tickets, 2, &open_ticket_row()));
    assert_eq!(names.impacted(&ops), vec!["q-b"]);

    ivm.unregister_query(names.id("q-b"));
    let ops = ivm.incremental_update(&insert(&tickets, 3, &open_ticket_row()));
    assert!(ops.is_empty());
}

/// The DNF counting result must agree with plain tree evaluation of the
/// filter — `evaluate` is the semantic oracle. Each row is inserted under a
/// fresh pkey to keep membership out of the picture: impacted must equal
/// exactly the filters the row image satisfies.
#[test]
fn counting_agrees_with_tree_evaluation() {
    use ComparisonOperator::*;
    use streamgres::ivm::evaluate;

    let tickets = table("tickets");
    let filters: Vec<Where> = vec![
        Where::condition("status", EQ, "OPEN"),
        Where::AND(vec![
            Where::condition("status", EQ, "OPEN"),
            Where::condition("points", GTE, 5),
        ]),
        Where::OR(vec![
            Where::condition("status", EQ, "OPEN"),
            Where::condition("points", GTE, 5),
        ]),
        Where::AND(vec![
            Where::OR(vec![
                Where::condition("status", EQ, "OPEN"),
                Where::condition("status", EQ, "TODO"),
            ]),
            Where::OR(vec![
                Where::condition("priority", EQ, "HIGH"),
                Where::condition("points", GTE, 5),
            ]),
        ]),
        Where::AND(vec![]),
        Where::OR(vec![]),
        Where::OR(vec![
            Where::condition("status", EQ, "NOPE"),
            Where::AND(vec![]),
        ]),
        Where::AND(vec![
            Where::condition("status", NEQ, "DONE"),
            Where::condition("priority", NOT_IN, Value::List(vec!["LOW".into()])),
        ]),
        Where::AND(vec![
            Where::condition("status", EQ, "OPEN"),
            Where::condition("status", EQ, "OPEN"),
        ]),
    ];
    let rows: Vec<Vec<(&str, Value)>> = vec![
        vec![
            ("status", "OPEN".into()),
            ("priority", "LOW".into()),
            ("points", 3.into()),
        ],
        vec![
            ("status", "OPEN".into()),
            ("priority", "HIGH".into()),
            ("points", 9.into()),
        ],
        vec![
            ("status", "TODO".into()),
            ("priority", "MEDIUM".into()),
            ("points", 5.into()),
        ],
        vec![
            ("status", "DONE".into()),
            ("priority", "LOW".into()),
            ("points", 9.into()),
        ],
        vec![("status", "NOPE".into()), ("points", 1.into())],
    ];

    let mut ivm = Local::new(SingleTableIVM::new(), Rc::new(MemoryStorage::new()));
    let names = Names::default();
    for (index, filter) in filters.iter().enumerate() {
        names.register(
            &mut ivm,
            format!("q{index:02}"),
            query(&tickets, filter.clone()),
        );
    }

    for (row_index, pairs) in rows.iter().enumerate() {
        let write = insert(&tickets, row_index as i64, pairs);
        let image = write.new_row_image().expect("inserts carry a row image");
        let expected: Vec<String> = filters
            .iter()
            .enumerate()
            .filter(|(_, filter)| evaluate(filter, &image.data, &mut 0))
            .map(|(index, _)| format!("q{index:02}"))
            .collect();
        let ops = ivm.incremental_update(&write);
        let got: Vec<String> = names.impacted(&ops);
        assert_eq!(got, expected, "row {row_index}: {pairs:?}");
    }
}

/// Identical queries under different uuids share the stored rows but keep
/// independently tagged views — same contents, separate subscriptions,
/// each receiving its own operations.
#[test]
fn identical_queries_maintain_independent_frames() {
    let tickets = table("tickets");
    let mut ivm = Local::new(SingleTableIVM::new(), Rc::new(MemoryStorage::new()));
    let names = Names::default();
    let filter = Where::condition("status", ComparisonOperator::EQ, "OPEN");
    let snapshot = names.register(&mut ivm, "q-a", query(&tickets, filter.clone()));
    assert!(snapshot.is_empty());
    names.register(&mut ivm, "q-b", query(&tickets, filter));

    let ops = ivm.incremental_update(&insert(&tickets, 1, &open_ticket_row()));
    assert_eq!(names.impacted(&ops), vec!["q-a", "q-b"]);

    assert_eq!(
        ivm.engine().rows_for(names.id("q-a")),
        ivm.engine().rows_for(names.id("q-b"))
    );
    assert_eq!(ivm.engine().rows_for(names.id("q-a")).unwrap().len(), 1);
}

/// A subscription registered late with a query structurally identical to
/// an existing one is served from the shared frame: the twin's current
/// rows come back as its snapshot `Add`s — storage is a stub here, so the
/// rows can only have come from the frame — and from then on both twins
/// route together.
#[test]
fn late_identical_registration_inherits_the_twins_rows() {
    let tickets = table("tickets");
    let mut ivm = Local::new(SingleTableIVM::new(), Rc::new(MemoryStorage::new()));
    let names = Names::default();
    names.register(&mut ivm, "early", query(&tickets, Where::AND(vec![])));
    for id in 1..=3 {
        ivm.incremental_update(&insert(&tickets, id, &open_ticket_row()));
    }

    let snapshot = names.register(&mut ivm, "late", query(&tickets, Where::AND(vec![])));
    assert_eq!(snapshot.len(), 3, "the twin's three rows arrive as Adds");
    assert!(
        snapshot
            .iter()
            .all(|op| matches!(op, DataFrameOperation::Add(..)))
    );
    assert_eq!(
        ivm.engine().rows_for(names.id("late")),
        ivm.engine().rows_for(names.id("early"))
    );
    assert_eq!(ivm.engine().stats().snapshots_shared, 1);

    let ops = ivm.incremental_update(&delete(&tickets, 1));
    assert_eq!(names.impacted(&ops), vec!["early", "late"]);
    assert_eq!(ivm.engine().rows_for(names.id("early")).unwrap().len(), 2);
    assert_eq!(ivm.engine().rows_for(names.id("late")).unwrap().len(), 2);
}

/// ORDER BY + LIMIT: the client receives exactly the requested rows while
/// the engine buffers twice as many. An arrival better than the storage
/// frontier enters the buffer (evicting the worst past capacity) and ships
/// only if it enters the page; a held row that worsens in place keeps its
/// buffer slot but leaves the page; removals drain the buffer to the limit
/// before a storage refill; and a buffered row surfaces without one.
#[test]
fn limit_window_admits_evicts_and_refills() {
    let tickets = table("tickets");
    let storage = Rc::new(MemoryStorage::new());
    let mut ivm = Local::new(SingleTableIVM::new(), storage.clone());
    let names = Names::default();
    for (id, points) in [(1, 10), (2, 20), (3, 30), (4, 40), (5, 50), (6, 60)] {
        storage.apply(&insert(&tickets, id, &[("points", points.into())]));
    }
    let windowed = SingleTableReadQuery::new(
        tickets.name.clone(),
        Where::AND(vec![]),
        OrderBy::new("points", Order::ASC),
        2,
    );
    let snapshot = names.register(&mut ivm, "w", windowed);
    assert_eq!(
        snapshot.len(),
        2,
        "the client receives the limit, not the buffer"
    );

    let admit = insert(&tickets, 7, &[("points", 5.into())]);
    storage.apply(&admit);
    let ops = ivm.incremental_update(&admit);
    assert_eq!(
        ops.len(),
        2,
        "5 enters the page and 20 leaves it, got {ops:?}"
    );
    assert!(
        matches!(&ops[0].op, DataFrameOperation::Delete(key, _) if key.pkey_value["id"] == Value::Int(2))
    );
    assert!(
        matches!(&ops[1].op, DataFrameOperation::Add(key, _) if key.pkey_value["id"] == Value::Int(7))
    );
    assert_eq!(
        ivm.engine().stats().window_evictions,
        1,
        "40 left the buffer without the client hearing of it"
    );

    let reject = insert(&tickets, 8, &[("points", 100.into())]);
    storage.apply(&reject);
    assert!(
        ivm.incremental_update(&reject).is_empty(),
        "worse than the boundary — the admission guard rejects it"
    );

    for id in [7, 1] {
        let removal = delete(&tickets, id);
        storage.apply(&removal);
        ivm.incremental_update(&removal);
    }
    assert_eq!(ivm.engine().rows_for(names.id("w")).unwrap().len(), 2);
    assert!(
        ivm.engine().stats().window_refills >= 1,
        "draining to the limit refilled the buffer from storage"
    );

    let worsen = update(&tickets, 2, &[("points", 999.into())]);
    storage.apply(&worsen);
    let ops = ivm.incremental_update(&worsen);
    assert_eq!(names.impacted(&ops), vec!["w"]);
    assert_eq!(
        ops.len(),
        2,
        "the worsened row leaves the page and the buffered 40 takes its place, got {ops:?}"
    );
    assert!(
        matches!(&ops[0].op, DataFrameOperation::Delete(key, _) if key.pkey_value["id"] == Value::Int(2))
    );
    assert!(
        matches!(&ops[1].op, DataFrameOperation::Add(key, _) if key.pkey_value["id"] == Value::Int(4))
    );

    let better = insert(&tickets, 9, &[("points", 45.into())]);
    storage.apply(&better);
    let ops = ivm.incremental_update(&better);
    assert!(
        ops.is_empty(),
        "45 is buffered behind the page of 30, 40, got {ops:?}"
    );
    assert_eq!(
        ivm.engine().stats().window_evictions,
        2,
        "the worsened row is the one a better arrival evicts"
    );

    let refills = ivm.engine().stats().window_refills;
    let removal = delete(&tickets, 3);
    storage.apply(&removal);
    let ops = ivm.incremental_update(&removal);
    assert!(
        matches!(&ops[1].op, DataFrameOperation::Add(key, _) if key.pkey_value["id"] == Value::Int(9)),
        "the buffered 45 surfaces without a refill, got {ops:?}"
    );
    assert_eq!(ivm.engine().stats().window_refills, refills);
}

/// `replace_query` leaves the filter ahead of the held rows until the
/// caller's fetch lands. A twin registering meanwhile is served what the
/// subscription holds so far and joins the read, which lands into both.
#[test]
fn replaced_query_shares_its_fetch_with_a_twin() {
    let tickets = table("tickets");
    let storage = Rc::new(MemoryStorage::new());
    let mut ivm = Local::new(SingleTableIVM::new(), storage.clone());
    let names = Names::default();
    let narrow = query(
        &tickets,
        Where::condition(
            "points",
            ComparisonOperator::IN,
            Value::List(vec![Value::Int(10)]),
        ),
    );
    let wide = query(
        &tickets,
        Where::condition(
            "points",
            ComparisonOperator::IN,
            Value::List(vec![Value::Int(10), Value::Int(20)]),
        ),
    );
    storage.apply(&insert(&tickets, 1, &[("points", 10.into())]));
    storage.apply(&insert(&tickets, 2, &[("points", 20.into())]));
    let snapshot = names.register(&mut ivm, "s", narrow);
    assert_eq!(snapshot.len(), 1);

    ivm.engine_mut().replace_query(names.id("s"), wide.clone());
    ivm.engine_mut()
        .fetch(names.id("s"), "points", &[Value::Int(20)]);
    let reads = ivm.engine().stats().storage_reads;
    names.register(&mut ivm, "t", wide);
    assert_eq!(
        ivm.engine().stats().snapshots_shared,
        1,
        "served from `s` though its read is out"
    );
    assert_eq!(
        ivm.engine().stats().storage_reads,
        reads,
        "no read of its own: it joined `s`'s"
    );
    assert_eq!(ivm.engine().rows_for(names.id("s")).unwrap().len(), 2);
    assert_eq!(
        ivm.engine().rows_for(names.id("t")).unwrap().len(),
        2,
        "the fetch landed into both"
    );
}

/// `replace_condition` behaves the same: the edit itself re-registers
/// nothing (only `conditions_replaced` moves); the caller prunes what
/// narrowed out and fetches what widened in, in the same call; a twin
/// registering while that fetch is out shares it, and both route on the
/// edited leaf.
#[test]
fn replaced_condition_shares_its_fetch_with_a_twin() {
    let tickets = table("tickets");
    let storage = Rc::new(MemoryStorage::new());
    let mut ivm = Local::new(SingleTableIVM::new(), storage.clone());
    let names = Names::default();
    let in_points = |points: i64| {
        Condition::new(
            "points",
            ComparisonOperator::IN,
            Value::List(vec![Value::Int(points)]),
        )
    };
    let with = |points: i64| query(&tickets, Where::Condition(in_points(points)));
    storage.apply(&insert(&tickets, 1, &[("points", 10.into())]));
    storage.apply(&insert(&tickets, 2, &[("points", 20.into())]));
    let snapshot = names.register(&mut ivm, "a", with(10));
    assert_eq!(snapshot.len(), 1);

    let before = ivm.engine().stats().clone();
    ivm.engine_mut()
        .replace_condition(names.id("a"), &in_points(10), in_points(20));
    let after = ivm.engine().stats();
    assert_eq!(after.disjuncts_registered, before.disjuncts_registered);
    assert_eq!(after.conditions_indexed, before.conditions_indexed);
    assert!(after.conditions_replaced > before.conditions_replaced);
    ivm.engine_mut()
        .delete_rows(names.id("a"), "points", &[Value::Int(10)]);
    ivm.engine_mut()
        .fetch(names.id("a"), "points", &[Value::Int(20)]);

    let reads = ivm.engine().stats().storage_reads;
    names.register(&mut ivm, "b", with(20));
    assert_eq!(ivm.engine().stats().snapshots_shared, 1);
    assert_eq!(ivm.engine().stats().storage_reads, reads);
    let held = ivm.engine().rows_for(names.id("b")).unwrap();
    assert_eq!(held.len(), 1, "the landed row and nothing pruned");
    assert!(held.contains_key(&DataFrameKey::new(pkey(2))));
    assert_eq!(ivm.engine().rows_for(names.id("a")).unwrap().len(), 1);

    let admitted = insert(&tickets, 3, &[("points", 20.into())]);
    storage.apply(&admitted);
    assert_eq!(
        names.impacted(&ivm.incremental_update(&admitted)),
        vec!["a", "b"],
        "the edited IN condition routes new writes"
    );
    let ignored = insert(&tickets, 4, &[("points", 10.into())]);
    storage.apply(&ignored);
    assert!(ivm.incremental_update(&ignored).is_empty());
}

/// A read serves the query, not the subscription: identical registrations
/// arriving while the first one's snapshot read is out issue nothing and
/// wait on that read, which lands into all of them — each with its own
/// window and page — so a burst of identical registrations costs one
/// storage read.
#[test]
fn identical_registrations_share_the_read_that_is_out() {
    let tickets = table("tickets");
    let mut engine = SingleTableIVM::new();
    let windowed = SingleTableReadQuery::new(
        tickets.name.clone(),
        Where::AND(vec![]),
        OrderBy::new("points", Order::ASC),
        2,
    );
    let (a, first) = engine.register_query(windowed.clone());
    assert!(first.is_empty(), "nothing has landed yet");
    let (b, second) = engine.register_query(windowed);
    assert!(
        second.is_empty(),
        "served from `a`, which holds nothing yet"
    );
    assert_eq!(engine.stats().snapshots_shared, 1);
    assert!(engine.is_pending(a) && engine.is_pending(b));
    let requests = engine.take_requests();
    assert_eq!(requests.len(), 1, "one read for the two registrations");

    let rows: Vec<(DataFrameKey, DataFrameRow)> = [(1, 10), (2, 20), (3, 30), (4, 40)]
        .iter()
        .map(|&(id, points)| {
            let write = insert(&tickets, id, &[("points", points.into())]);
            (
                write.pkey_value().clone(),
                write.new_row_image().unwrap().clone(),
            )
        })
        .collect();
    let landed = engine.land_fetch(&requests[0], &rows);
    let page = |sub: SubId| landed.iter().filter(|update| update.query == sub).count();
    assert_eq!(page(a), 2, "the page of two for `a`, got {landed:?}");
    assert_eq!(page(b), 2, "and for `b`");
    assert!(!engine.is_pending(a) && !engine.is_pending(b));
    assert_eq!(engine.rows_for(a), engine.rows_for(b));
    assert!(engine.take_requests().is_empty(), "no read left to run");
}

/// A `LIMIT 0` subscription is permanently empty: an empty registration
/// snapshot, and later matching writes never admit.
#[test]
fn limit_zero_subscription_stays_empty() {
    let tickets = table("tickets");
    let storage = Rc::new(MemoryStorage::new());
    let mut ivm = Local::new(SingleTableIVM::new(), storage.clone());
    let names = Names::default();
    storage.apply(&insert(&tickets, 1, &[("points", 10.into())]));
    let zero = SingleTableReadQuery::new(
        tickets.name.clone(),
        Where::AND(vec![]),
        OrderBy::new("points", Order::ASC),
        0,
    );
    assert!(names.register(&mut ivm, "z", zero).is_empty());

    let w = insert(&tickets, 2, &[("points", 20.into())]);
    storage.apply(&w);
    assert!(ivm.incremental_update(&w).is_empty());
    assert!(ivm.engine().rows_for(names.id("z")).unwrap().is_empty());
}

/// A DESC window mirrors the ASC behaviors: the page shows the largest
/// rows, admission requires strictly beating the smallest buffered value,
/// eviction drops the smallest, and refills walk downward.
#[test]
fn desc_window_admits_evicts_and_refills() {
    let tickets = table("tickets");
    let storage = Rc::new(MemoryStorage::new());
    let mut ivm = Local::new(SingleTableIVM::new(), storage.clone());
    let names = Names::default();
    for (id, points) in [(1, 10), (2, 20), (3, 30), (4, 40), (5, 50), (6, 60)] {
        storage.apply(&insert(&tickets, id, &[("points", points.into())]));
    }
    let windowed = SingleTableReadQuery::new(
        tickets.name.clone(),
        Where::AND(vec![]),
        OrderBy::new("points", Order::DESC),
        2,
    );
    let snapshot = names.register(&mut ivm, "w", windowed);
    assert_eq!(snapshot.len(), 2);
    let held = |ivm: &Ivm| -> Vec<Value> {
        let mut held: Vec<Value> = ivm
            .engine()
            .rows_for(names.id("w"))
            .unwrap()
            .values()
            .map(|row| row.data["points"].clone())
            .collect();
        held.sort_by_key(|value| match value {
            Value::Int(i) => *i,
            _ => 0,
        });
        held
    };
    assert_eq!(
        held(&ivm),
        vec![Value::Int(50), Value::Int(60)],
        "DESC shows the two LARGEST"
    );

    let admit = insert(&tickets, 7, &[("points", 100.into())]);
    storage.apply(&admit);
    let ops = ivm.incremental_update(&admit);
    assert_eq!(
        ops.len(),
        2,
        "100 enters the page and 50 leaves it (30 leaves the buffer), got {ops:?}"
    );
    assert!(
        matches!(&ops[0].op, DataFrameOperation::Delete(key, _) if key.pkey_value["id"] == Value::Int(5))
    );
    assert!(
        matches!(&ops[1].op, DataFrameOperation::Add(key, _) if key.pkey_value["id"] == Value::Int(7))
    );
    assert_eq!(ivm.engine().stats().window_evictions, 1);

    let reject = insert(&tickets, 8, &[("points", 5.into())]);
    storage.apply(&reject);
    assert!(ivm.incremental_update(&reject).is_empty());

    for id in [7, 6] {
        let removal = delete(&tickets, id);
        storage.apply(&removal);
        ivm.incremental_update(&removal);
    }
    assert_eq!(
        held(&ivm),
        vec![Value::Int(40), Value::Int(50)],
        "drained to the limit — refilled downward from storage; the page is exact"
    );
    assert!(ivm.engine().stats().window_refills >= 1);
}

/// A fetch into a windowed subscription maintains the window: fetched
/// rows enter the buffer and overflow evicts the worst, while the client
/// sees only the page's change.
#[test]
fn fetch_respects_the_window() {
    let tickets = table("tickets");
    let storage = Rc::new(MemoryStorage::new());
    let mut ivm = Local::new(SingleTableIVM::new(), storage.clone());
    let names = Names::default();
    for (id, points) in [(1, 10), (2, 20), (3, 30), (4, 40)] {
        storage.apply(&insert(&tickets, id, &[("points", points.into())]));
    }
    let windowed = SingleTableReadQuery::new(
        tickets.name.clone(),
        Where::AND(vec![]),
        OrderBy::new("points", Order::ASC),
        2,
    );
    assert_eq!(names.register(&mut ivm, "w", windowed).len(), 2);
    storage.apply(&insert(&tickets, 5, &[("points", 1.into())]));

    ivm.engine_mut()
        .fetch(names.id("w"), "points", &[Value::Int(1)]);
    let ops: Vec<DataFrameOperation> = ivm.pump().into_iter().map(|update| update.op).collect();
    assert_eq!(
        ops.len(),
        2,
        "the fetched 1 enters the page and 20 leaves it, got {ops:?}"
    );
    assert!(
        matches!(&ops[0], DataFrameOperation::Delete(key, _) if key.pkey_value["id"] == Value::Int(2))
    );
    assert!(
        matches!(&ops[1], DataFrameOperation::Add(key, _) if key.pkey_value["id"] == Value::Int(5))
    );
    assert_eq!(ivm.engine().rows_for(names.id("w")).unwrap().len(), 2);
    assert_eq!(
        ivm.engine().stats().window_evictions,
        1,
        "40 overflowed the buffer"
    );
}

/// The identical-query snapshot happens WITHOUT a storage round-trip: a
/// row committed to storage but not yet routed through the engine is
/// invisible to a twin's snapshot, while a registration with no twin
/// still reads storage and sees it.
#[test]
fn identical_registration_skips_storage() {
    let tickets = table("tickets");
    let storage = Rc::new(MemoryStorage::new());
    let mut ivm = Local::new(SingleTableIVM::new(), storage.clone());
    let names = Names::default();
    let open = Where::condition("status", ComparisonOperator::EQ, "OPEN");
    names.register(&mut ivm, "q-a", query(&tickets, open.clone()));

    let routed = insert(&tickets, 1, &open_ticket_row());
    storage.apply(&routed);
    ivm.incremental_update(&routed);
    storage.apply(&insert(&tickets, 2, &open_ticket_row()));

    let snapshot = names.register(&mut ivm, "q-b", query(&tickets, open));
    assert_eq!(snapshot.len(), 1, "served from q-a's rows, not storage");
    assert_eq!(snapshot[0].key(), &DataFrameKey::new(pkey(1)));

    let snapshot = names.register(&mut ivm, "q-c", query(&tickets, Where::AND(vec![])));
    assert_eq!(snapshot.len(), 2, "no twin — storage is consulted");
}

/// Regression (review): the admission boundary is anchored at the storage
/// frontier, not at the worst held row. After a delete leaves the buffer
/// below capacity, an arrival beyond the frontier is still rejected (the
/// rows still in storage are better) while one inside it is buffered for
/// both twins, out of sight until a page drains to it, and the refill that
/// follows a drain fetches from the frontier so the page stays exact.
#[test]
fn window_boundary_survives_a_deletion() {
    let tickets = table("tickets");
    let storage = Rc::new(MemoryStorage::new());
    let mut ivm = Local::new(SingleTableIVM::new(), storage.clone());
    let names = Names::default();
    for id in 1..=8 {
        storage.apply(&insert(&tickets, id, &[("points", (id * 10).into())]));
    }
    let windowed = SingleTableReadQuery::new(
        tickets.name.clone(),
        Where::AND(vec![]),
        OrderBy::new("points", Order::ASC),
        2,
    );
    assert_eq!(names.register(&mut ivm, "w", windowed.clone()).len(), 2);
    assert_eq!(names.register(&mut ivm, "twin", windowed).len(), 2);

    let removal = delete(&tickets, 1);
    storage.apply(&removal);
    ivm.incremental_update(&removal);
    assert_eq!(ivm.engine().rows_for(names.id("w")).unwrap().len(), 2);
    assert_eq!(
        ivm.engine().stats().window_refills,
        0,
        "below capacity, above the limit: no refill"
    );

    let beyond = insert(&tickets, 9, &[("points", 1000.into())]);
    storage.apply(&beyond);
    assert!(
        ivm.incremental_update(&beyond).is_empty(),
        "beyond the frontier (40): rejected for both subscriptions even with room in the buffer"
    );

    let within = insert(&tickets, 10, &[("points", 35.into())]);
    storage.apply(&within);
    let ops = ivm.incremental_update(&within);
    assert!(
        ops.is_empty(),
        "inside the frontier: buffered, behind the page of 20, 30, got {ops:?}"
    );

    let removal = delete(&tickets, 2);
    storage.apply(&removal);
    let ops = ivm.incremental_update(&removal);
    assert_eq!(names.impacted(&ops), vec!["twin", "w"]);
    assert!(
        ops.iter().any(|update| matches!(
            &update.op,
            DataFrameOperation::Add(key, _) if key.pkey_value["id"] == Value::Int(10)
        )),
        "the buffered 35 takes the vacated slot on both pages, got {ops:?}"
    );
    assert_eq!(
        ivm.engine().stats().window_refills,
        0,
        "served from the buffer"
    );

    let removal = delete(&tickets, 3);
    storage.apply(&removal);
    ivm.incremental_update(&removal);
    let mut held: Vec<i64> = ivm
        .engine()
        .rows_for(names.id("w"))
        .unwrap()
        .values()
        .map(|row| match row.data["points"] {
            Value::Int(points) => points,
            _ => unreachable!(),
        })
        .collect();
    held.sort_unstable();
    assert_eq!(
        held,
        vec![35, 40],
        "the refill walked storage from the frontier; the page is exact"
    );
    assert!(ivm.engine().stats().window_refills >= 1);
}

/// Regression (review): rows tying the frontier are reachable. With four
/// rows sharing the boundary value and two of them buffered, refills fetch
/// from the frontier inclusive and dedup the held ties, so the page never
/// shows a strictly worse row while a tied one sits in storage; once
/// storage is exhausted there is no boundary and arrivals are buffered.
#[test]
fn window_refill_reaches_rows_tying_the_frontier() {
    let tickets = table("tickets");
    let storage = Rc::new(MemoryStorage::new());
    let mut ivm = Local::new(SingleTableIVM::new(), storage.clone());
    let names = Names::default();
    for (id, points) in [(1, 1), (2, 2), (3, 3), (4, 3), (5, 3), (6, 3), (7, 5)] {
        storage.apply(&insert(&tickets, id, &[("points", points.into())]));
    }
    let windowed = SingleTableReadQuery::new(
        tickets.name.clone(),
        Where::AND(vec![]),
        OrderBy::new("points", Order::ASC),
        2,
    );
    assert_eq!(names.register(&mut ivm, "w", windowed).len(), 2);

    for id in [1, 2] {
        let removal = delete(&tickets, id);
        storage.apply(&removal);
        ivm.incremental_update(&removal);
    }
    let points_of = |ivm: &Ivm| -> Vec<i64> {
        let mut held: Vec<i64> = ivm
            .engine()
            .rows_for(names.id("w"))
            .unwrap()
            .values()
            .map(|row| match row.data["points"] {
                Value::Int(points) => points,
                _ => unreachable!(),
            })
            .collect();
        held.sort_unstable();
        held
    };
    assert_eq!(
        points_of(&ivm),
        vec![3, 3],
        "the refill fetched the unheld ties, not the 5"
    );

    let shown_ids = |ivm: &Ivm| -> Vec<i64> {
        ivm.engine()
            .rows_for(names.id("w"))
            .unwrap()
            .keys()
            .map(|key| match key.pkey_value["id"] {
                Value::Int(id) => id,
                _ => unreachable!(),
            })
            .collect()
    };
    for id in shown_ids(&ivm) {
        let removal = delete(&tickets, id);
        storage.apply(&removal);
        ivm.incremental_update(&removal);
    }
    assert_eq!(
        points_of(&ivm),
        vec![3, 3],
        "the two remaining ties come out of the buffer and the refill, ahead of the 5"
    );

    let arrival = insert(&tickets, 8, &[("points", 4.into())]);
    storage.apply(&arrival);
    assert!(
        ivm.incremental_update(&arrival).is_empty(),
        "storage exhausted, so no boundary: the 4 is buffered behind the ties"
    );
    let removal = delete(&tickets, shown_ids(&ivm)[0]);
    storage.apply(&removal);
    let ops = ivm.incremental_update(&removal);
    assert!(
        ops.iter().any(|update| matches!(
            &update.op,
            DataFrameOperation::Add(key, _) if key.pkey_value["id"] == Value::Int(8)
        )),
        "the buffered 4 surfaces ahead of the 5, got {ops:?}"
    );
    assert_eq!(points_of(&ivm), vec![3, 4]);
}

/// Disjunct identity is canonical: the same conditions in a different
/// order, whether written that way or reached by an in-place edit, map to
/// one shared counter rather than a duplicate.
#[test]
fn disjuncts_are_canonical_regardless_of_condition_order() {
    let tickets = table("tickets");
    let mut ivm = Local::new(SingleTableIVM::new(), Rc::new(MemoryStorage::new()));
    let names = Names::default();
    let open = Where::condition("status", ComparisonOperator::EQ, "OPEN");
    let mine = Where::condition(
        "assigned_to",
        ComparisonOperator::IN,
        Value::List(vec!["a".into()]),
    );
    names.register(
        &mut ivm,
        "ab",
        query(&tickets, Where::AND(vec![open.clone(), mine.clone()])),
    );
    let links = ivm.engine().stats().conditions_indexed;
    assert_eq!(links, 2, "two conditions linked to one counter");

    names.register(
        &mut ivm,
        "ba",
        query(&tickets, Where::AND(vec![mine.clone(), open.clone()])),
    );
    assert_eq!(
        ivm.engine().stats().conditions_indexed,
        links,
        "the reversed filter shares the counter: no new links"
    );

    let widened = Condition::new(
        "assigned_to",
        ComparisonOperator::IN,
        Value::List(vec!["a".into(), "b".into()]),
    );
    let Where::Condition(narrow) = mine.clone() else {
        unreachable!()
    };
    ivm.engine_mut()
        .replace_condition(names.id("ab"), &narrow, widened.clone());
    let links_after_edit = ivm.engine().stats().conditions_indexed;
    names.register(
        &mut ivm,
        "fresh",
        query(
            &tickets,
            Where::AND(vec![Where::Condition(widened), open.clone()]),
        ),
    );
    assert_eq!(
        ivm.engine().stats().conditions_indexed,
        links_after_edit,
        "a fresh registration of the edited shape shares the edited counter"
    );
}

/// The column index reaches every operator family with the predicate
/// semantics of tree evaluation: equality with numeric coercion, `IN`,
/// the negated forms (a `NOT IN` holding `NULL` never matches), each range
/// operator at and around its threshold, and `NULL`, `NaN` and mixed-type
/// writes.
#[test]
fn column_index_matches_every_operator_family() {
    use ComparisonOperator::*;
    let tickets = table("tickets");
    let mut ivm = Local::new(SingleTableIVM::new(), Rc::new(MemoryStorage::new()));
    let names = Names::default();
    let subscriptions: Vec<(&str, Where)> = vec![
        ("eq", Where::condition("points", EQ, 5)),
        ("eq-float", Where::condition("points", EQ, 5.0)),
        (
            "in",
            Where::condition("points", IN, Value::List(vec![1.into(), 2.into()])),
        ),
        ("neq", Where::condition("points", NEQ, 5)),
        (
            "not-in",
            Where::condition("points", NOT_IN, Value::List(vec![1.into(), 2.into()])),
        ),
        (
            "not-in-null",
            Where::condition("points", NOT_IN, Value::List(vec![1.into(), Value::Null])),
        ),
        ("gt", Where::condition("points", GT, 5)),
        ("gte", Where::condition("points", GTE, 5)),
        ("lt", Where::condition("points", LT, 5)),
        ("lte", Where::condition("points", LTE, 5)),
        ("str", Where::condition("points", EQ, "5")),
    ];
    for (uuid, filter) in &subscriptions {
        names.register(&mut ivm, *uuid, query(&tickets, filter.clone()));
    }
    let cases: Vec<(Value, Vec<&str>)> = vec![
        (5.into(), vec!["eq", "eq-float", "gte", "lte", "not-in"]),
        (
            Value::Float(5.0),
            vec!["eq", "eq-float", "gte", "lte", "not-in"],
        ),
        (4.into(), vec!["lt", "lte", "neq", "not-in"]),
        (6.into(), vec!["gt", "gte", "neq", "not-in"]),
        (1.into(), vec!["in", "lt", "lte", "neq"]),
        (Value::String("5".into()), vec!["neq", "not-in", "str"]),
        (Value::Null, vec![]),
        (Value::Float(f64::NAN), vec!["gt", "gte", "neq", "not-in"]),
    ];
    for (id, (value, expected)) in cases.into_iter().enumerate() {
        let write = insert(&tickets, id as i64 + 1, &[("points", value.clone())]);
        let ops = ivm.incremental_update(&write);
        assert_eq!(names.impacted(&ops), expected, "points = {value:?}");
    }
}

/// Routing cost follows the matches, not the vocabulary: fifty distinct
/// equality conditions on one column cost one matched condition per write.
#[test]
fn routing_probes_columns_instead_of_evaluating_every_condition() {
    use ComparisonOperator::*;
    let tickets = table("tickets");
    let mut ivm = Local::new(SingleTableIVM::new(), Rc::new(MemoryStorage::new()));
    let names = Names::default();
    for points in 0..50 {
        let uuid = format!("points-{points}");
        names.register(
            &mut ivm,
            uuid.as_str(),
            query(&tickets, Where::condition("points", EQ, points)),
        );
    }
    let before = ivm.engine().stats().clone();
    let ops = ivm.incremental_update(&insert(&tickets, 1, &[("points", 7.into())]));
    let cost = ivm.engine().stats().diff(&before);
    assert_eq!(names.impacted(&ops), vec!["points-7"]);
    assert_eq!(
        cost.conditions_evaluated, 1,
        "one candidate, not fifty evaluations"
    );
    assert_eq!(cost.index_hits, 1);
    assert!(cost.columns_probed >= 1);
}

/// Range routing for `Float(NaN)` agrees with predicate evaluation and
/// PostgreSQL's `float8` total order: `NaN` enters `>`, `>=` views on
/// insert, stays held when an existing row updates to `NaN`, and `NaN`
/// thresholds route finite and infinite writes consistently.
#[test]
fn float_nan_range_routing_matches_predicate_evaluation() {
    use ComparisonOperator::*;
    let tickets = table("tickets");
    let mut ivm = Local::new(SingleTableIVM::new(), Rc::new(MemoryStorage::new()));
    let names = Names::default();
    let filters: Vec<(&str, Where)> = vec![
        ("gt-5", Where::condition("points", GT, 5.0)),
        ("gte-inf", Where::condition("points", GTE, f64::INFINITY)),
        ("lt-inf", Where::condition("points", LT, f64::INFINITY)),
        ("gt-nan", Where::condition("points", GT, f64::NAN)),
        ("gte-nan", Where::condition("points", GTE, f64::NAN)),
        ("lt-nan", Where::condition("points", LT, f64::NAN)),
        ("lte-nan", Where::condition("points", LTE, f64::NAN)),
    ];
    for (name, filter) in &filters {
        names.register(&mut ivm, *name, query(&tickets, filter.clone()));
    }
    let values = [
        Value::Float(f64::NEG_INFINITY),
        Value::Int(5),
        Value::Float(f64::INFINITY),
        Value::Numeric(Numeric::Infinity),
        Value::Float(f64::NAN),
        Value::Float(-f64::NAN),
        Value::Numeric(Numeric::NaN),
        Value::Null,
    ];
    for (index, value) in values.iter().enumerate() {
        let write = insert(&tickets, index as i64 + 1, &[("points", value.clone())]);
        let ops = ivm.incremental_update(&write);
        let row = write.new_row_image().expect("insert carries a row");
        let mut expected: Vec<&str> = filters
            .iter()
            .filter(|(_, filter)| streamgres::ivm::evaluate(filter, &row.data, &mut 0))
            .map(|(name, _)| *name)
            .collect();
        expected.sort_unstable();
        assert_eq!(names.impacted(&ops), expected, "points = {value:?}");
    }
    let seed = insert(&tickets, 100, &[("points", Value::Float(10.0))]);
    let seeded = ivm.incremental_update(&seed);
    assert!(names.impacted(&seeded).iter().any(|name| name == "gt-5"));
    let to_nan = update(&tickets, 100, &[("points", Value::Float(f64::NAN))]);
    let updated = ivm.incremental_update(&to_nan);
    assert!(
        updated
            .iter()
            .any(|delta| names.targets(delta, "gt-5") && matches!(delta.op, DataFrameOperation::Add(..))),
        "updating a held row to NaN keeps it in `points > 5.0`"
    );
    assert!(
        !updated
            .iter()
            .any(|delta| names.targets(delta, "gt-5") && matches!(delta.op, DataFrameOperation::Delete(..))),
        "updating a held row to NaN must not delete it from `points > 5.0`"
    );
}

/// Deltas are folded per row: three subscriptions holding one row
/// receive it as one delta naming all three, whoever they belong to (the
/// engine knows subscriptions, not clients); a row that leaves one
/// subscription and is rewritten for the others is a `Delete` for the one
/// and one `Add` for the rest; and a subscription let go hears nothing
/// more.
#[test]
fn updates_are_folded_per_row() {
    let tickets = table("tickets");
    let mut ivm = Local::new(SingleTableIVM::new(), Rc::new(MemoryStorage::new()));
    let names = Names::default();
    names.register(
        &mut ivm,
        "open",
        query(
            &tickets,
            Where::condition("status", ComparisonOperator::EQ, "OPEN"),
        ),
    );
    names.register(&mut ivm, "all", query(&tickets, Where::AND(vec![])));
    names.register(&mut ivm, "also-all", query(&tickets, Where::AND(vec![])));

    let ops = ivm.incremental_update(&insert(&tickets, 1, &open_ticket_row()));
    assert_eq!(ops.len(), 1, "one delta for the row, got {ops:?}");
    assert_eq!(ops[0].target_count(), 3, "naming every subscription");
    assert!(
        names.targets(&ops[0], "open")
            && names.targets(&ops[0], "all")
            && names.targets(&ops[0], "also-all")
    );

    let mut done_row = open_ticket_row();
    done_row[0] = ("status", "DONE".into());
    let ops = ivm.incremental_update(&update(&tickets, 1, &done_row));
    assert_eq!(
        ops.len(),
        2,
        "the row leaves `open` and is replaced for the other two, got {ops:?}"
    );
    assert!(matches!(ops[0].op, DataFrameOperation::Delete(..)));
    assert_eq!(names.impacted(&ops[..1]), ["open"]);
    assert!(matches!(ops[1].op, DataFrameOperation::Add(..)));
    assert_eq!(names.impacted(&ops[1..]), ["all", "also-all"]);

    ivm.unregister_query(names.id("all"));
    assert!(ivm.engine().rows_for(names.id("all")).is_none());
    let ops = ivm.incremental_update(&delete(&tickets, 1));
    assert_eq!(ops.len(), 1);
    assert_eq!(names.impacted(&ops), ["also-all"]);
}

/// A column the change feed left out of an update (a large value
/// PostgreSQL reported unchanged) keeps its held value: the subscriber
/// sees the whole row, not one with the column gone.
#[test]
fn an_update_missing_a_column_keeps_the_held_value() {
    let tickets = table("tickets");
    let storage = Rc::new(MemoryStorage::new());
    let mut ivm = Local::new(SingleTableIVM::new(), storage.clone());
    let names = Names::default();
    names.register(
        &mut ivm,
        "q-open",
        query(
            &tickets,
            Where::condition("status", ComparisonOperator::EQ, "OPEN"),
        ),
    );
    ivm.incremental_update(&insert(&tickets, 1, &open_ticket_row()));

    let partial: HashMap<ColumnName, Value> = HashMap::from([
        ("id".into(), Value::Int(1)),
        ("status".into(), "OPEN".into()),
        ("priority".into(), "HIGH".into()),
        ("points".into(), 3.into()),
    ]);
    let write = WriteQuery::UPDATE(UpdateQuery {
        table: tickets.name.clone(),
        pkey_value: DataFrameKey::new(pkey(1)),
        record: DataFrameRow::from(partial),
    });
    let ops = ivm.incremental_update(&write);
    let added = ops
        .iter()
        .find_map(|update| match &update.op {
            DataFrameOperation::Add(_, row) => Some(row.clone()),
            _ => None,
        })
        .expect("the open row is re-added with its new image");
    assert_eq!(
        added.data.get(&ColumnName::from("assigned_to")),
        Some(&Value::from("aniket")),
        "the column the feed left out keeps its held value"
    );
    assert_eq!(
        added.data.get(&ColumnName::from("priority")),
        Some(&Value::from("HIGH")),
        "the columns the feed carried are the new ones"
    );
}

// ── Donor sharing (Phase 1) ────────────────────────────────────────────────

/// A `SingleTableReadQuery` on `table` ordered by `id` ASC with the given
/// `limit` and an empty filter — the base for donor-sharing tests that
/// need an exact limit rather than the standard 100.
fn windowed_query(table: &DbTable, limit: u32) -> SingleTableReadQuery {
    SingleTableReadQuery::new(
        table.name.clone(),
        Where::AND(vec![]),
        OrderBy::new("id", Order::ASC),
        limit,
    )
}

/// Build `(key, row)` pairs for `land_fetch` from the given ids.
fn fetch_rows(table: &DbTable, ids: std::ops::RangeInclusive<i64>) -> Vec<(DataFrameKey, DataFrameRow)> {
    ids.map(|id| {
        let w = insert(table, id, &[("points", (id * 10).into())]);
        (w.pkey_value().clone(), w.new_row_image().unwrap().clone())
    })
    .collect()
}

/// A donor with `LIMIT 50` and a child with `LIMIT 20`, same shape: the
/// child's snapshot comes from the donor's held rows — zero storage
/// reads and one `snapshots_shared`.
#[test]
fn donor_serves_smaller_limit_without_a_storage_read() {
    let tickets = table("tickets");
    let storage = Rc::new(MemoryStorage::new());
    let mut ivm = Local::new(SingleTableIVM::new(), storage.clone());
    let names = Names::default();

    for id in 1..=40 {
        storage.apply(&insert(&tickets, id, &[("points", (id * 10).into())]));
    }

    // Donor: LIMIT 50 — reads 2×50 = 100, gets all 40; storage exhausted.
    names.register(&mut ivm, "donor", windowed_query(&tickets, 50));
    let reads_after_donor = ivm.engine().stats().storage_reads;
    assert_eq!(reads_after_donor, 1, "donor issued one snapshot read");

    // Child: LIMIT 20 — same shape, smaller limit → served from donor.
    let snapshot = names.register(&mut ivm, "child", windowed_query(&tickets, 20));
    assert_eq!(
        ivm.engine().stats().snapshots_shared,
        1,
        "child shared the donor's snapshot"
    );
    assert_eq!(
        ivm.engine().stats().storage_reads,
        reads_after_donor,
        "child issued no storage read of its own"
    );
    assert_eq!(snapshot.len(), 20, "the client sees its limit, not the buffer");
    let held = ivm.engine().rows_for(names.id("child")).unwrap();
    assert_eq!(held.len(), 20, "rows_for returns the visible prefix (the limit)");
}

/// The ids of a snapshot's rows, in the order they were delivered — the
/// `ORDER BY id ASC` prefix a client should see.
fn snapshot_ids(snapshot: &[DataFrameOperation]) -> Vec<i64> {
    snapshot
        .iter()
        .filter_map(|op| match op {
            DataFrameOperation::Add(key, _) => Some(key),
            _ => None,
        })
        .filter_map(key_id)
        .collect()
}

/// The `id` of a frame key, `None` for a key without one.
fn key_id(key: &DataFrameKey) -> Option<i64> {
    match key.pkey_value.get("id") {
        Some(Value::Int(id)) => Some(*id),
        _ => None,
    }
}

/// A donor's shared rows are the child's own top rows in order — the
/// first `child.limit` by the `ORDER BY`, not an arbitrary subset — and
/// the `donors_shared` counter says the donor path, not the twin path,
/// served it.
#[test]
fn donor_shares_the_childs_own_top_rows_in_order() {
    let tickets = table("tickets");
    let storage = Rc::new(MemoryStorage::new());
    let mut ivm = Local::new(SingleTableIVM::new(), storage.clone());
    let names = Names::default();

    for id in 1..=40 {
        storage.apply(&insert(&tickets, id, &[("points", (id * 10).into())]));
    }

    names.register(&mut ivm, "donor", windowed_query(&tickets, 50));
    let snapshot = names.register(&mut ivm, "child", windowed_query(&tickets, 20));
    assert_eq!(
        snapshot_ids(&snapshot),
        (1..=20).collect::<Vec<_>>(),
        "the child sees its own top 20 by ORDER BY, in order"
    );
    assert_eq!(ivm.engine().stats().donors_shared, 1);
}

/// A twin of a windowed query copies every row the shared frame holds; a
/// donor share of a larger-limit query copies only the child's buffer plus
/// one row (`2×limit + 1`).  The `ops_add` delta of each registration is
/// the copy size — the twin's is the donor's whole held set, the donor
/// share's is bounded by the child.
#[test]
fn twin_copies_every_held_row_while_a_donor_copies_only_the_childs_buffer() {
    let tickets = table("tickets");
    let storage = Rc::new(MemoryStorage::new());
    let mut ivm = Local::new(SingleTableIVM::new(), storage.clone());
    let names = Names::default();

    for id in 1..=80 {
        storage.apply(&insert(&tickets, id, &[("points", (id * 10).into())]));
    }

    // Donor: LIMIT 50 → full-reads 2×50 = 100, gets all 80; storage
    // exhausted, so it holds every matching row.
    names.register(&mut ivm, "donor", windowed_query(&tickets, 50));
    assert_eq!(ivm.engine().stats().storage_reads, 1);

    // Twin: the identical query → takes every row the donor holds.
    let ops_before = ivm.engine().stats().ops_add;
    names.register(&mut ivm, "twin", windowed_query(&tickets, 50));
    let twin_copied = ivm.engine().stats().ops_add - ops_before;
    assert_eq!(
        twin_copied, 80,
        "a twin copies every row the donor holds"
    );
    assert_eq!(
        ivm.engine().stats().donors_shared,
        0,
        "the twin path served it"
    );

    // Child: same shape, smaller limit → copies only 2×10 + 1 rows.
    let ops_before = ivm.engine().stats().ops_add;
    names.register(&mut ivm, "child", windowed_query(&tickets, 10));
    let donor_copied = ivm.engine().stats().ops_add - ops_before;
    assert_eq!(
        donor_copied, 21,
        "a donor share copies the child's buffer plus one row"
    );
    assert_eq!(ivm.engine().stats().donors_shared, 1);
    assert!(
        donor_copied < twin_copied,
        "the donor share is bounded by the child, the twin is not"
    );
}

/// After sharing, a write that lands near the top reaches the child like
/// any other subscriber: a new best row displaces its worst shown row
/// through the window, with no storage read.
#[test]
fn a_row_arriving_at_the_top_reaches_the_shared_child() {
    let tickets = table("tickets");
    let storage = Rc::new(MemoryStorage::new());
    let mut ivm = Local::new(SingleTableIVM::new(), storage.clone());
    let names = Names::default();

    for id in 1..=40 {
        storage.apply(&insert(&tickets, id, &[("points", (id * 10).into())]));
    }

    names.register(&mut ivm, "donor", windowed_query(&tickets, 50));
    let snapshot = names.register(&mut ivm, "child", windowed_query(&tickets, 20));
    assert_eq!(snapshot_ids(&snapshot), (1..=20).collect::<Vec<_>>());
    let reads = ivm.engine().stats().storage_reads;

    // A new row better than everything held (id 0 sorts first).
    let deltas = ivm.incremental_update(&insert(&tickets, 0, &[("points", 0.into())]));
    let child = names.id("child");
    let mut ids: Vec<i64> = deltas
        .into_iter()
        .filter(|delta| delta.targets().any(|target| target.sub == child))
        .filter_map(|delta| match delta.op {
            DataFrameOperation::Add(ref key, _) => key_id(key),
            DataFrameOperation::Delete(ref key, _) => key_id(key),
        })
        .collect();
    ids.sort();
    assert_eq!(
        ids,
        vec![0, 20],
        "the new best row enters the child's prefix and its worst leaves"
    );
    assert_eq!(
        ivm.engine().stats().storage_reads,
        reads,
        "no read: the child's window is a live subscription like any other"
    );
}

/// After sharing, deletions that drain the child's buffer below its
/// limit ask for a refill — the child is not a frozen copy of the
/// donor's rows but a maintained window of its own, fetching the next
/// rows from storage as its own rows disappear.
#[test]
fn deletions_after_sharing_refill_the_childs_window() {
    let tickets = table("tickets");
    let storage = Rc::new(MemoryStorage::new());
    let mut ivm = Local::new(SingleTableIVM::new(), storage.clone());
    let names = Names::default();

    // 80 rows: the donor's LIMIT 25 full-reads 2×25 = 50 and stops
    // behind a live frontier, so storage keeps 30 rows the child has
    // never seen — exactly what a refill must reach.
    for id in 1..=80 {
        storage.apply(&insert(&tickets, id, &[("points", (id * 10).into())]));
    }

    names.register(&mut ivm, "donor", windowed_query(&tickets, 25));
    let snapshot = names.register(&mut ivm, "child", windowed_query(&tickets, 10));
    assert_eq!(snapshot_ids(&snapshot), (1..=10).collect::<Vec<_>>());
    assert_eq!(ivm.engine().stats().donors_shared, 1);

    // Drain the child's buffer past its limit: deleting its best rows
    // must ask storage for the next ones rather than leave the child
    // short.
    for id in 1..=15 {
        ivm.incremental_update(&delete(&tickets, id));
    }
    assert!(
        ivm.engine().stats().window_refills >= 1,
        "draining the shared child's window asked for a refill"
    );

    let held = ivm.engine().rows_for(names.id("child")).unwrap();
    let mut held_ids: Vec<i64> = held.keys().filter_map(key_id).collect();
    held_ids.sort();
    assert_eq!(
        held_ids,
        (16..=25).collect::<Vec<_>>(),
        "the child shows the best rows storage still has, in order"
    );
}

/// An unbounded donor (`LIMIT u32::MAX`) has no window and holds every
/// matching row.  When its held count is small enough (at most
/// `2×child.limit + 1`), a finite child of the same shape is served
/// without a storage read.
#[test]
fn unbounded_donor_serves_finite_child() {
    let tickets = table("tickets");
    let storage = Rc::new(MemoryStorage::new());
    let mut ivm = Local::new(SingleTableIVM::new(), storage.clone());
    let names = Names::default();

    // 10 rows: within the child's 2×5+1 = 11 copy budget.
    for id in 1..=10 {
        storage.apply(&insert(&tickets, id, &[("points", (id * 10).into())]));
    }

    let unbounded = SingleTableReadQuery {
        table: tickets.name.clone(),
        filter: Arc::new(Where::AND(vec![])),
        order_by: vec![OrderBy::new("id", Order::ASC)],
        limit: u32::MAX,
    };
    names.register(&mut ivm, "unbounded", unbounded);
    let reads = ivm.engine().stats().storage_reads;

    let snapshot = names.register(&mut ivm, "child", windowed_query(&tickets, 5));
    assert_eq!(ivm.engine().stats().snapshots_shared, 1);
    assert_eq!(ivm.engine().stats().storage_reads, reads, "no extra read");
    assert_eq!(snapshot.len(), 5);
}

/// An unbounded donor that holds more rows than the child would copy
/// (`2×child.limit + 1`) is skipped: the child issues its own storage
/// read rather than copying a large list.
#[test]
fn large_unbounded_donor_is_skipped() {
    let tickets = table("tickets");
    let storage = Rc::new(MemoryStorage::new());
    let mut ivm = Local::new(SingleTableIVM::new(), storage.clone());
    let names = Names::default();

    // 30 rows: well past the child's 2×5+1 = 11 copy budget.
    for id in 1..=30 {
        storage.apply(&insert(&tickets, id, &[("points", (id * 10).into())]));
    }

    let unbounded = SingleTableReadQuery {
        table: tickets.name.clone(),
        filter: Arc::new(Where::AND(vec![])),
        order_by: vec![OrderBy::new("id", Order::ASC)],
        limit: u32::MAX,
    };
    names.register(&mut ivm, "unbounded", unbounded);
    let reads = ivm.engine().stats().storage_reads;

    names.register(&mut ivm, "child", windowed_query(&tickets, 5));
    assert_eq!(
        ivm.engine().stats().snapshots_shared,
        0,
        "unbounded donor was skipped"
    );
    assert_eq!(
        ivm.engine().stats().storage_reads,
        reads + 1,
        "child issued its own storage read"
    );
}

/// A child that arrives before any donor issues its own snapshot read.
/// A donor arriving later does not retroactively eliminate that read.
#[test]
fn child_before_donor_issues_its_own_read() {
    let tickets = table("tickets");
    let storage = Rc::new(MemoryStorage::new());
    let mut ivm = Local::new(SingleTableIVM::new(), storage.clone());
    let names = Names::default();

    for id in 1..=30 {
        storage.apply(&insert(&tickets, id, &[("points", (id * 10).into())]));
    }

    let snapshot = names.register(&mut ivm, "child", windowed_query(&tickets, 20));
    assert_eq!(snapshot.len(), 20);
    let reads_after_child = ivm.engine().stats().storage_reads;
    assert_eq!(reads_after_child, 1, "child read on its own");

    names.register(&mut ivm, "donor", windowed_query(&tickets, 50));
    assert_eq!(
        ivm.engine().stats().storage_reads,
        reads_after_child + 1,
        "donor reads independently; child's read was not avoided"
    );
}

/// A donor whose snapshot read is still in flight is not eligible:
/// the child falls back to its own snapshot read rather than inheriting
/// a cleared frontier.
#[test]
fn pending_donor_falls_back_to_own_read() {
    let tickets = table("tickets");
    let mut engine = SingleTableIVM::new();

    let donor_q = windowed_query(&tickets, 50);
    let (donor, _) = engine.register_query(donor_q);
    assert!(engine.is_pending(donor), "donor's read is still out");

    // The donor is mid-read → child cannot use it as a donor.
    let (child, _) = engine.register_query(windowed_query(&tickets, 20));
    assert!(
        engine.is_pending(child),
        "child issued its own read (no eligible donor)"
    );
    assert_eq!(
        engine.stats().snapshots_shared,
        0,
        "no sharing when the donor is mid-read"
    );
    let requests = engine.take_requests();
    assert_eq!(requests.len(), 2, "one read per registration");
}

/// A donor whose read set a live frontier but covers fewer rows than
/// `2 × child_limit` is not eligible: the child falls back to its own
/// snapshot read rather than trusting a short buffer.  The donor limit
/// is larger than the child's, so this is the `covers` rule and not the
/// limit-adjacency filter rejecting the donor outright.
#[test]
fn under_covering_donor_falls_back_to_own_read() {
    let tickets = table("tickets");
    let mut engine = SingleTableIVM::new();

    // Donor LIMIT 15 → read limit 2×15 = 30.  Land 18 rows with a
    // worst_read at the last one: the frontier is live at that row, so
    // 17 rows sit strictly inside it — past the donor's own limit of 15
    // (no refill) but short of 2×10 = 20 for a child LIMIT 10.
    let (donor, _) = engine.register_query(windowed_query(&tickets, 15));
    let requests = engine.take_requests();
    assert_eq!(requests.len(), 1);
    assert_eq!(requests[0].query.limit, 30, "snapshot read is 2 × limit");
    let rows = fetch_rows(&tickets, 1..=18);
    let worst = rows.last().unwrap().1.clone();
    engine.land_read(&requests[0], &rows, Some(&worst));
    assert!(!engine.is_pending(donor), "donor read landed");
    assert!(
        engine.frontier_of(donor).is_some(),
        "the landed worst row left a live frontier"
    );

    // Child LIMIT 10 needs 2×10 = 20 covered rows; donor has 17.
    let (child, _) = engine.register_query(windowed_query(&tickets, 10));
    assert!(
        engine.is_pending(child),
        "child fell back: donor covers 17 rows, needs 20"
    );
    assert_eq!(engine.stats().snapshots_shared, 0, "no donor sharing");
}

/// A donor whose live frontier covers at least `2 × child_limit` rows is
/// eligible even though storage has more rows beyond its frontier: the
/// happy path of the `covers` rule, not the storage-exhausted shortcut.
#[test]
fn live_frontier_donor_that_covers_serves_the_child() {
    let tickets = table("tickets");
    let storage = Rc::new(MemoryStorage::new());
    let mut ivm = Local::new(SingleTableIVM::new(), storage.clone());
    let names = Names::default();

    // Exactly 30 rows: the donor's LIMIT 15 full-reads 2×15 = 30, so
    // its worst row is read and the frontier stays live at it — storage
    // may hold nothing more, but the window does not know that.  29
    // rows sit strictly inside the frontier, covering 2×10 = 20.
    for id in 1..=30 {
        storage.apply(&insert(&tickets, id, &[("points", (id * 10).into())]));
    }

    names.register(&mut ivm, "donor", windowed_query(&tickets, 15));
    let reads = ivm.engine().stats().storage_reads;
    assert_eq!(reads, 1, "donor issued one snapshot read");

    let snapshot = names.register(&mut ivm, "child", windowed_query(&tickets, 10));
    assert_eq!(
        ivm.engine().stats().snapshots_shared,
        1,
        "child shared the donor's live-frontier rows"
    );
    assert_eq!(
        ivm.engine().stats().storage_reads,
        reads,
        "child issued no storage read of its own"
    );
    assert_eq!(snapshot.len(), 10, "the client sees its limit");
}

/// Donor selection walks the shape index from the child's limit up: the
/// closest covering donor first, a larger one only if the closest does
/// not cover, and an unbounded donor (`u32::MAX`) only as a last resort.
/// The child copies only its own buffer plus one row (`2×limit + 1`),
/// so the `ops_add` delta is the same whichever donor wins — the
/// selection is what the test pins, not the copy size.
#[test]
fn closest_covering_donor_is_preferred() {
    let tickets = table("tickets");
    let storage = Rc::new(MemoryStorage::new());
    let mut ivm = Local::new(SingleTableIVM::new(), storage.clone());
    let names = Names::default();

    for id in 1..=200 {
        storage.apply(&insert(&tickets, id, &[("points", (id * 10).into())]));
    }

    // Near: LIMIT 25 → full-reads 50 and holds 50 behind a live frontier.
    names.register(&mut ivm, "near", windowed_query(&tickets, 25));
    // Far: LIMIT 50 → full-reads 100 and holds 100.
    names.register(&mut ivm, "far", windowed_query(&tickets, 50));
    // Unbounded: holds every one of the 200 rows.
    let unbounded = SingleTableReadQuery {
        table: tickets.name.clone(),
        filter: Arc::new(Where::AND(vec![])),
        order_by: vec![OrderBy::new("id", Order::ASC)],
        limit: u32::MAX,
    };
    names.register(&mut ivm, "unbounded", unbounded);

    // Child LIMIT 10 needs 2×10 = 20 covered rows.  All three donors
    // cover it (50, 100, 200 held); the closest — "near" — must win.
    let ops_before = ivm.engine().stats().ops_add;
    let snapshot = names.register(&mut ivm, "child", windowed_query(&tickets, 10));
    let tagged = ivm.engine().stats().ops_add - ops_before;
    assert_eq!(
        tagged,
        21,
        "only the child's buffer plus one row is tagged (2×10 + 1)"
    );
    assert_eq!(ivm.engine().stats().snapshots_shared, 1);
    assert_eq!(snapshot.len(), 10);
}

/// A closer donor that does not cover is skipped for a farther one that
/// does — `find_donor` wants the closest **eligible** donor, not merely
/// the next limit up.
#[test]
fn under_covering_near_donor_yields_to_a_far_covering_one() {
    let tickets = table("tickets");
    let mut engine = SingleTableIVM::new();

    // Near: LIMIT 15, full-reads 30 but lands only 18 with a live
    // frontier at the last → 17 covered, short of 2×10 = 20.
    let (near, _) = engine.register_query(windowed_query(&tickets, 15));
    let mut requests = engine.take_requests();
    assert_eq!(requests.len(), 1);
    let rows = fetch_rows(&tickets, 1..=18);
    let worst = rows.last().unwrap().1.clone();
    engine.land_read(&requests[0], &rows, Some(&worst));
    assert!(!engine.is_pending(near));
    assert!(engine.frontier_of(near).is_some(), "near's frontier is live");

    // Far: LIMIT 40, full-reads 80 but lands 30 short → storage
    // exhausted (no frontier), so it holds every matching row and
    // covers the child whatever `covers` would say.
    let (far, _) = engine.register_query(windowed_query(&tickets, 40));
    requests = engine.take_requests();
    assert_eq!(requests.len(), 1, "far does not use near (near does not cover)");
    engine.land_fetch(&requests[0], &fetch_rows(&tickets, 1..=30));
    assert!(!engine.is_pending(far));
    assert!(
        engine.frontier_of(far).is_none(),
        "far's short read left storage exhausted"
    );

    // Child LIMIT 10 needs 20 covered rows: near has 17 and is skipped;
    // far is exhausted and must serve it.
    let ops_before = engine.stats().ops_add;
    let (child, _) = engine.register_query(windowed_query(&tickets, 10));
    let tagged = engine.stats().ops_add - ops_before;
    assert_eq!(engine.stats().snapshots_shared, 1, "child shared");
    assert!(!engine.is_pending(child), "child issued no read of its own");
    assert_eq!(
        tagged,
        21,
        "the child copies its buffer plus one row, not the far donor's 30"
    );
}

/// An unbounded donor is a last resort: the selection walks finite
/// limits first, so any finite donor that covers the child wins even
/// when the unbounded one would copy fewer rows to do it.  The reads are
/// landed by hand here, each subscription fed a different row count —
/// that is the point of the test, choosing by limit class rather than
/// by held-row count.
#[test]
fn unbounded_donor_is_a_last_resort() {
    let tickets = table("tickets");
    let mut engine = SingleTableIVM::new();

    // Finite: LIMIT 20, full-reads 40 and lands 22 with a live frontier
    // → 21 covered rows, just enough for a child LIMIT 10 (needs 20).
    // Registered before the unbounded one so it is not itself served
    // from it.
    let (finite, _) = engine.register_query(windowed_query(&tickets, 20));
    let mut requests = engine.take_requests();
    assert_eq!(requests.len(), 1);
    let rows = fetch_rows(&tickets, 1..=22);
    let worst = rows.last().unwrap().1.clone();
    engine.land_read(&requests[0], &rows, Some(&worst));
    assert!(!engine.is_pending(finite));
    assert!(engine.frontier_of(finite).is_some());

    // Unbounded: lands only 12 rows — in production an unbounded list
    // holds the whole table and is the most expensive to copy from;
    // here it is fed fewer rows than the finite donor holds on purpose,
    // to prove the choice is by donor class (finite first), not by
    // held-row count.
    let unbounded = SingleTableReadQuery {
        table: tickets.name.clone(),
        filter: Arc::new(Where::AND(vec![])),
        order_by: vec![OrderBy::new("id", Order::ASC)],
        limit: u32::MAX,
    };
    let (full, _) = engine.register_query(unbounded);
    requests = engine.take_requests();
    assert_eq!(requests.len(), 1, "unbounded cannot take a finite donor");
    engine.land_fetch(&requests[0], &fetch_rows(&tickets, 1..=12));
    assert!(!engine.is_pending(full));

    // The finite donor covers and must win over the unbounded one.
    let ops_before = engine.stats().ops_add;
    let (child, _) = engine.register_query(windowed_query(&tickets, 10));
    let tagged = engine.stats().ops_add - ops_before;
    assert_eq!(engine.stats().snapshots_shared, 1);
    assert_eq!(engine.stats().donors_shared, 1, "the donor path served it");
    assert!(!engine.is_pending(child));
    assert_eq!(
        tagged, 21,
        "the child copies its buffer plus one row, whichever donor serves it"
    );
}

/// A donor that unregisters removes its shape entry: a new child of the
/// same shape has no donor and issues its own read. A previously shared
/// child keeps its rows and window.
#[test]
fn donor_unregister_frees_the_shape_entry() {
    let tickets = table("tickets");
    let storage = Rc::new(MemoryStorage::new());
    let mut ivm = Local::new(SingleTableIVM::new(), storage.clone());
    let names = Names::default();

    for id in 1..=40 {
        storage.apply(&insert(&tickets, id, &[("points", (id * 10).into())]));
    }

    names.register(&mut ivm, "donor", windowed_query(&tickets, 50));
    let snapshot = names.register(&mut ivm, "child", windowed_query(&tickets, 20));
    assert_eq!(snapshot.len(), 20);
    assert_eq!(ivm.engine().stats().snapshots_shared, 1);

    ivm.unregister_query(names.id("donor"));
    assert!(
        ivm.engine().rows_for(names.id("child")).is_some(),
        "child keeps its rows after the donor leaves"
    );

    // New query same shape as donor (limit 30).  The remaining "child"
    // has limit 20 and cannot donate to a larger limit; no twin either.
    let late = windowed_query(&tickets, 30);
    let reads_before = ivm.engine().stats().storage_reads;
    names.register(&mut ivm, "late", late);
    assert_eq!(
        ivm.engine().stats().storage_reads,
        reads_before + 1,
        "no donor available: late child reads on its own"
    );
    assert_eq!(
        ivm.engine().stats().snapshots_shared,
        1,
        "no additional sharing"
    );
}

/// Identical limits use the twin path (`identical_subscription`), not the
/// donor path: `snapshots_shared` is 1 and no extra read is issued.
#[test]
fn identical_limits_use_the_twin_path() {
    let tickets = table("tickets");
    let storage = Rc::new(MemoryStorage::new());
    let mut ivm = Local::new(SingleTableIVM::new(), storage.clone());
    let names = Names::default();

    for id in 1..=30 {
        storage.apply(&insert(&tickets, id, &[("points", (id * 10).into())]));
    }

    names.register(&mut ivm, "a", windowed_query(&tickets, 20));
    let reads = ivm.engine().stats().storage_reads;

    let snapshot = names.register(&mut ivm, "b", windowed_query(&tickets, 20));
    assert_eq!(ivm.engine().stats().snapshots_shared, 1, "twin sharing");
    assert_eq!(ivm.engine().stats().storage_reads, reads);
    assert_eq!(snapshot.len(), 20);
}

/// A page is never a donor: page admission accounting differs from a
/// plain window, so the child falls back to its own read even when the
/// page's limit is large enough.
#[test]
fn page_is_never_a_donor() {
    let tickets = table("tickets");
    let storage = Rc::new(MemoryStorage::new());
    let mut ivm = Local::new(SingleTableIVM::new(), storage.clone());
    let names = Names::default();

    for id in 1..=40 {
        storage.apply(&insert(&tickets, id, &[("points", (id * 10).into())]));
    }

    // A page read whole IS in the shape index (shares=true) but
    // find_donor must still skip it via `is_page()`.
    let page_q = windowed_query(&tickets, 50);
    let (_page_sub, _) = ivm.engine_mut().register_page(page_q, PageSpec::new(true, 50));
    // Drain the page's read through Local.
    let _ = ivm.pump();
    let reads_after_page = ivm.engine().stats().storage_reads;
    assert!(reads_after_page >= 1, "page issued at least one read");

    // A plain child of the same shape: the page is in by_shape but
    // find_donor skips it (is_page), so the child reads on its own.
    names.register(&mut ivm, "child", windowed_query(&tickets, 20));
    assert_eq!(
        ivm.engine().stats().snapshots_shared,
        0,
        "pages are not donors"
    );
    assert!(
        ivm.engine().stats().storage_reads > reads_after_page,
        "child issued its own read"
    );
}
