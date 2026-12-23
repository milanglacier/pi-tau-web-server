import duckdb

db = duckdb.connect("data/warehouse.duckdb", read_only=True)
db.sql("SELECT plan, churn FROM churn_by_plan WHERE month = '2026-10-01'").show()
