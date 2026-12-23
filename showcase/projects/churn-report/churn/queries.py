CHURN_BY_MONTH = """
SELECT
    date_trunc('month', day) AS month,
    count(*) FILTER (WHERE cancelled) / count(*) AS churn
FROM member_months
WHERE month <= ?
GROUP BY month
ORDER BY month DESC
LIMIT 6
"""
