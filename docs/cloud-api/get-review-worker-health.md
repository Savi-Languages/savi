# GET /v2/review-worker/health

The public response contains only a status. It never starts Review work.

| HTTP | Status | Meaning |
| --- | --- | --- |
| 200 | healthy | A scheduled batch completed within five minutes. |
| 200 | idle | No recent completion. Scale-to-zero is normal. |
| 503 | storage_unavailable | Reading the completion timestamp failed. |

Monitor scheduled executions separately. See the
[worker runbook](../operations/review-worker.md).
