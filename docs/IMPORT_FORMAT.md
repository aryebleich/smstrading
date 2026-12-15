# Brightolio → Tickerline member file

Brightolio exports one JSON file. Upload it in **Admin → Brightolio move**. Both sides use the same `IMPORT_SECRET`, a long random string kept as a GitHub secret.

```json
{
  "payload": "<the JSON below, as one string>",
  "signature": "<hex HMAC-SHA256 of the payload string, key = IMPORT_SECRET>"
}
```

Payload:

```json
{
  "format": "brightolio-members-v1",
  "exportedAt": "2026-06-16T12:00:00Z",
  "members": [
    { "id": "brightolio-user-id", "phone": "+15551234567",
      "watchlist": ["AAPL", "MSFT"], "alerts": ["AAPL ABOVE 250", "MSFT MOVE 5", "TSLA NEWS"] },
    { "id": "another", "phone": "+15557654321", "optedOut": true }
  ]
}
```

Signing it in Node: `crypto.createHmac('sha256', IMPORT_SECRET).update(payloadString).digest('hex')`.

What happens on upload:
- A file with a bad signature is refused, and so is any change made after signing.
- `optedOut: true` adds a permanent suppression. That number is never texted, and can't be signed up again until the person texts START.
- Everyone else becomes a **pending** record. They get no consent and no texts. You download a CSV of one-time claim links, and Brightolio sends each member their link through its own channel.
- A member who opens the link and taps **Yes, text me** becomes a member. Their consent is recorded with the exact `service-claim-v1` wording, time and IP, their watchlist and alerts are switched on, and a welcome text is sent.
- Unclaimed records are deleted after 90 days.
- At most 50,000 members per file. Up to 25 alerts per member are kept; invalid symbols and alerts are dropped.
