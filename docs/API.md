# OMLAL — REST API Reference

Human-readable mirror of `docs/openapi.yaml` (OpenAPI 3.1) and
`../INTEGRATION_CONTRACT.md` §4. If they disagree, the contract wins.

- **Base URL (dev):** `http://localhost:4000`
- **Content type:** `application/json; charset=utf-8` for every request and response
- **Auth:** guest bearer token (`Authorization: Bearer v1.…`) or `x-admin-token`
- **Errors:** always `{ "error": { "code", "message", "details?" } }`
- **Hidden score:** no public response ever contains `misery`.

---

## 1. Endpoint overview

| # | Method | Path | Auth | Success | Purpose |
| --- | --- | --- | --- | --- | --- |
| 1 | `GET` | `/api/health` | — | `200 HealthResponse` | Liveness probe |
| 2 | `GET` | `/api/config` | — | `200 AppConfig` | Rule constants for the client |
| 3 | `GET` | `/api/cards` | — | `200 CardListResponse` | Public deck browser |
| 4 | `GET` | `/api/cards/categories` | — | `200 CategoryListResponse` | Distinct categories |
| 5 | `POST` | `/api/rooms` | — | `201 SessionResponse` | Create room, caller is host |
| 6 | `POST` | `/api/rooms/{code}/join` | — | `200 SessionResponse` | Join or reconnect |
| 7 | `GET` | `/api/rooms/{code}` | — | `200 RoomStateResponse` | Public sanitized snapshot |
| 8 | `POST` | `/api/rooms/{code}/start` | Bearer (host) | `200 RoomStateResponse` | Host start, round 1 |
| 9 | `POST` | `/api/ai/cards` | `x-admin-token` | `200 AiCardsResponse` | Generate admin card drafts |

All other in-game actions are **socket-only** (see §6). `code` is exactly 5 chars
matching `^[A-HJ-NP-Z2-9]{5}$` (no `0`, `O`, `1`, `I`).

### Rate limits (defaults, per IP unless noted)

| Bucket | Endpoints | Limit |
| --- | --- | --- |
| read | `/api/health`, `/api/config`, `/api/cards*`, `/api/rooms/{code}` | 120 / min |
| write | `POST /api/rooms`, `/join`, `/start` | 30 / min |
| admin | `POST /api/ai/cards` | 10 / min, plus `ADMIN_TOKEN` |

Exceeding a bucket → `429 RATE_LIMITED`. Limits are configurable; the contract only
requires the code.

---

## 2. Common shapes

### 2.1 `PublicCard` — never has `misery`

```json
{ "id": "c001", "text": "הפגישה התחילה באיחור של חצי שעה", "category": "עבודה" }
```

### 2.2 `GameStateView`

```json
{
  "roomCode": "K7M2Q",
  "phase": "guessing",
  "hostId": "p_7f3a91",
  "players": [
    {
      "id": "p_7f3a91", "name": "דנה", "avatar": "panda", "cards": 3,
      "isHost": true, "isReader": true, "connected": true, "hasGuessed": false
    },
    {
      "id": "p_2b8c04", "name": "יוסי", "avatar": "fox", "cards": 1,
      "isHost": false, "isReader": false, "connected": true, "hasGuessed": true
    }
  ],
  "round": {
    "index": 1,
    "readerId": "p_7f3a91",
    "card": { "id": "c001", "text": "הפגישה התחילה באיחור של חצי שעה", "category": "עבודה" },
    "revealedCard": null,
    "myGuess": 40,
    "submittedCount": 1,
    "totalGuessers": 2,
    "deadlineAt": "2026-11-29T18:45:00.000Z",
    "results": null
  },
  "targetCards": 10,
  "winnerIds": [],
  "version": 7,
  "updatedAt": "2026-11-29T18:44:15.000Z",
  "serverTime": "2026-11-29T18:44:15.120Z"
}
```

`myGuess` is per-recipient. On the public REST snapshot it is always `null`.
`revealedCard` and `results` are non-null only in `reveal` / `game_over`.

### 2.3 `SessionResponse`

```json
{
  "roomCode": "K7M2Q",
  "playerId": "p_7f3a91",
  "token": "v1.eyJzdWIiOiJwXzdmM2E5MSIsInJvb20iOiJLN00yUSJ9.5t…",
  "state": { "roomCode": "K7M2Q", "phase": "lobby" }
}
```

`state` is abbreviated above; every `SessionResponse` carries the full
`GameStateView` from §2.2.

### 2.4 `ErrorEnvelope`

```json
{ "error": { "code": "ROOM_FULL", "message": "החדר מלא", "details": { "maxPlayers": 8 } } }
```

---

## 3. System endpoints

### `GET /api/health`

```json
{ "status": "ok", "version": "1.0.0", "uptimeSeconds": 123 }
```

### `GET /api/config`

```json
{
  "minPlayers": 2,
  "maxPlayers": 8,
  "targetCards": 10,
  "perfectRange": 5,
  "closeRange": 15,
  "perfectAward": 2,
  "closeAward": 1,
  "roundSeconds": 45,
  "reconnectGraceSeconds": 60,
  "aiEnabled": false,
  "version": "1.0.0"
}
```

---

## 4. Cards

### `GET /api/cards`

Query: `limit` 1–50 (default 20), `offset` ≥ 0 (default 0), `category` exact Hebrew
match. Unknown query keys are stripped. **Never returns `misery`.**

```json
{
  "items": [
    { "id": "c001", "text": "הפגישה התחילה באיחור של חצי שעה", "category": "עבודה" },
    { "id": "c002", "text": "האוטובוס עבר בדיוק כשהגעת לתחנה", "category": "תחבורה" }
  ],
  "total": 254
}
```

### `GET /api/cards/categories`

```json
{ "items": ["עבודה", "משפחה", "חברים", "תחבורה"] }
```

Errors: `400 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL`.

---

## 5. Rooms

### `POST /api/rooms`

Body:

```json
{ "name": "דנה", "avatar": "panda" }
```

- `name`: 2–20 chars after trim.
- `avatar`: preset id, `^[a-z][a-z0-9_-]{0,23}$`.

`201`:

```json
{
  "roomCode": "K7M2Q",
  "playerId": "p_7f3a91",
  "token": "v1.eyJzdWIiOiJwXzdmM2E5MSIsInJvb20iOiJLN00yUSJ9.5t…",
  "state": {
    "roomCode": "K7M2Q",
    "phase": "lobby",
    "hostId": "p_7f3a91",
    "players": [
      { "id": "p_7f3a91", "name": "דנה", "avatar": "panda", "cards": 0,
        "isHost": true, "isReader": false, "connected": true, "hasGuessed": false }
    ],
    "round": null,
    "targetCards": 10,
    "winnerIds": [],
    "version": 1,
    "updatedAt": "2026-11-29T18:40:00.000Z",
    "serverTime": "2026-11-29T18:40:00.010Z"
  }
}
```

Errors: `400 VALIDATION_ERROR`, `429 RATE_LIMITED`.

### `POST /api/rooms/{code}/join`

New seat — omit `playerId` and `token`:

```json
{ "name": "יוסי", "avatar": "fox" }
```

Reconnect — send the stored pair:

```json
{
  "name": "יוסי",
  "avatar": "fox",
  "playerId": "p_2b8c04",
  "token": "v1.eyJzdWIiOiJwXzJiOGMwNCIsInJvb20iOiJLN00yUSJ9.9a…"
}
```

`200 SessionResponse` with a **fresh** token. Rules:

- New seat requires `phase === "lobby"`, a free seat (< 8), and a unique name.
- Reconnect requires a valid, unexpired, room-scoped token for that `playerId`;
  it works after the game started and restores seat, cards and guess.
- A name collision with another seated player → `NAME_TAKEN`.
- Unknown/expired room → `NOT_FOUND`.

Errors: `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `404 NOT_FOUND`,
`409 ROOM_FULL | ROOM_STARTED | NAME_TAKEN | CONFLICT`, `429 RATE_LIMITED`.

### `GET /api/rooms/{code}`

Public snapshot, no auth, `myGuess` always `null`.

```json
{ "state": { "roomCode": "K7M2Q", "phase": "guessing" } }
```

Abbreviated; all `GameStateView` fields (§2.2) are present, with `myGuess: null`.
`404 NOT_FOUND` for unknown, closed or expired rooms.

### `POST /api/rooms/{code}/start`

Host-only, `Authorization: Bearer <token>`. No body. Requires ≥ 2 seated players and
`phase === "lobby"`. Equivalent to the `game:start` socket command.

`200`:

```json
{ "state": { "roomCode": "K7M2Q", "phase": "guessing", "round": { "index": 1 } } }
```

Abbreviated; all `GameStateView` fields (§2.2) are present, including the drawn
`round.card` and `round.deadlineAt`.

Errors: `401 UNAUTHORIZED`, `403 FORBIDDEN` (not host),
`404 NOT_FOUND`, `409 NOT_ENOUGH_PLAYERS | ROOM_STARTED`, `429 RATE_LIMITED`.

---

## 6. AI (admin only)

### `POST /api/ai/cards`

Headers: `x-admin-token: <ADMIN_TOKEN>`, `Content-Type: application/json`.

```json
{ "count": 5, "category": "עבודה", "theme": "פגישות", "persist": false }
```

- `count` 1–50, `category` 1–40, `theme` ≤ 200, `persist` default `false`.
- Drafts are validated (length, Hebrew, uniqueness) before returning.
- Persistence requires `persist: true` **and** `AI_ALLOW_PERSIST=true`.
- This is the **only** endpoint allowed to return `misery`, and only to the admin.

`200`:

```json
{
  "provider": "local",
  "persisted": false,
  "items": [
    {
      "id": "ai_9f2c1d",
      "text": "הפגישה נגררה לשעה נוספת בלי סדר יום",
      "category": "עבודה",
      "misery": 63
    }
  ]
}
```

Errors: `400 VALIDATION_ERROR`, `401 UNAUTHORIZED` (missing/wrong admin token),
`403 FORBIDDEN`, `429 RATE_LIMITED`, `502 UPSTREAM_ERROR`, `503 AI_DISABLED`.

---

## 7. Error codes

| Code | HTTP | Hebrew user-facing message | Typical cause |
| --- | --- | --- | --- |
| `VALIDATION_ERROR` | 400 | הנתונים שהוזנו אינם תקינים | bad body/query/path, unknown enum |
| `UNAUTHORIZED` | 401 | פג תוקף ההתחברות, נסו להיכנס שוב | missing/expired/bad token, wrong room |
| `FORBIDDEN` | 403 | אין לך הרשאה לפעולה הזו | non-host start, non-admin AI |
| `NOT_FOUND` | 404 | החדר לא נמצא | unknown/closed/expired room or route |
| `ROOM_FULL` | 409 | החדר מלא | 8 seats taken |
| `ROOM_STARTED` | 409 | המשחק כבר התחיל | new seat after `lobby` |
| `NOT_ENOUGH_PLAYERS` | 409 | צריך לפחות 2 שחקנים כדי להתחיל | start with < 2 |
| `NAME_TAKEN` | 409 | השם הזה כבר תפוס בחדר | duplicate display name |
| `CONFLICT` | 409 | הפעולה לא אפשרית במצב הנוכחי | stale/duplicate command |
| `RATE_LIMITED` | 429 | יותר מדי בקשות, נסו שוב בעוד רגע | bucket exhausted |
| `AI_DISABLED` | 503 | יצירת קלפים עם AI כבויה כרגע | `AI_ENABLED=false` |
| `UPSTREAM_ERROR` | 502 | שגיאה בשירות ה-AI, נסו שוב מאוחר יותר | provider failure/timeout |
| `INTERNAL` | 500 | שגיאה פנימית בשרת, נסו שוב | unexpected error |

`details` is optional and machine-readable (e.g. `{ "maxPlayers": 8 }`,
`{ "field": "name" }`). It never contains `misery`, tokens or stack traces.

---

## 8. Realtime boundary

The REST API deliberately does **not** expose gameplay mutations. The following are
Socket.IO events (contract §6), not HTTP routes:

| Event | Allowed | Ack |
| --- | --- | --- |
| `room:subscribe` | any valid token/guest | `{ ok, state }` |
| `room:state` | member | `{ ok, state }` |
| `game:start` | host | `{ ok, state }` |
| `round:next` | any member | `{ ok, state }` |
| `guess:submit` | member, `guessing` | `{ ok, submittedCount, state }` |
| `round:reveal` | member, all submitted or deadline | `{ ok, state }` |
| `game:restart` | host, `game_over` | `{ ok, state }` |
| `room:leave` | member | `{ ok }` |

Pushes: `state:update`, `round:revealed`, `game:over`, `room:closed`, `error:event`.
Socket errors use `{ ok: false, error: { code, message } }` with the same codes and
Hebrew messages as above. `misery` appears only in `round:revealed` /
`reveal`-phase `state:update`, never in an ack before reveal.

---

## 9. Client rules

1. Send `Authorization: Bearer <token>` on `/start`; send the token in the socket
   `auth` object (or `room:subscribe.token`).
2. Persist `{ roomCode, playerId, token, name, avatar }` under `omlal.session.v1`.
3. On reconnect, call `/join` with `playerId` + `token`, then `room:subscribe`.
4. Trust `state.version`: ignore any `state:update` with a version ≤ the last applied.
5. Use `state.serverTime` to offset countdowns; never trust the device clock.
6. Never assume `misery` is available before `phase === "reveal"`.
