from churn.queries import CHURN_BY_MONTH


def test_month_without_members_has_no_row(db):
    assert db.execute(CHURN_BY_MONTH, ["2020-01-01"]).fetchall() == []
