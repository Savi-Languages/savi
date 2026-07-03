# `GET /v2/health`

> New here? See the [concepts primer](../README.md).

> Liveness probe — confirms the cloud process is up and serving HTTP.

- **Surface:** cloud (savi-cloud)
- **Auth:** none (liveness)
- **Handler:** `crates/savi-cloud/src/routes.rs::health`

## Request

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| (path params) | — | — | None |
| (query params) | — | — | None |
| (body) | — | — | None |

## Response

| Status | Body |
| --- | --- |
| `200 OK` | `ok` |

The handler returns the static string `"ok"` as `text/plain` — not JSON. There is no error path.

```
ok
```

## Behaviour

Returns immediately with `200 ok`. Touches no auth, no store, no analyzers — it only proves the axum process is accepting requests. Suitable as a load-balancer / uptime health check.

## Related

- [`README.md`](./README.md) — endpoint index
