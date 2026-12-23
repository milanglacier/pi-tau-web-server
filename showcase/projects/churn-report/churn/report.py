"""The monthly churn report."""

import argparse

import duckdb

from churn.queries import CHURN_BY_MONTH


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--month", required=True)
    args = parser.parse_args()
    db = duckdb.connect("data/warehouse.duckdb", read_only=True)
    print(db.execute(CHURN_BY_MONTH, [args.month]).pl())


if __name__ == "__main__":
    main()
