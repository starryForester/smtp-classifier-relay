# smtp-classifier-relay

Haraka SMTP relay that classifies every incoming message with a local LLM and stamps the result as an `X-Classification` header before forwarding to an upstream target.

Stack: Haraka on port 2525, Ollama running `llama3.2` locally, MailHog as the upstream catch-all (web UI at :8025).

## Running

```bash
docker compose up --build
```

First boot downloads the `llama3.2` model (~2 GB) before starting Haraka, so it takes a few minutes. After that it's instant because the model is cached in a Docker volume. You'll know it's ready when Haraka logs start showing on port 2525.

## Sending a test email

With `swaks`:

```bash
swaks --to test@example.com --from me@example.com \
  --server localhost:2525 \
  --header "Subject: can you send me a quote?" \
  --body "Hi, I need pricing for 200 units of Widget Pro."
```

Or with Python if you don't have swaks:

```bash
python3 -c "
import smtplib
from email.message import EmailMessage
msg = EmailMessage()
msg['From'] = 'me@example.com'
msg['To']   = 'test@example.com'
msg['Subject'] = 'Request for quote'
msg.set_content('Could you send me pricing for 200 units?')
with smtplib.SMTP('localhost', 2525) as s:
    s.send_message(msg)
print('sent')
"
```

## Verifying the result

Open MailHog at http://localhost:8025, click the message, MIME tab. You should see:

```
X-Classification: quote_request
```

Or check from the terminal:

```bash
curl -s http://localhost:8025/api/v2/messages | \
  python3 -c "
import sys, json
for m in json.load(sys.stdin)['items']:
    cls = (m['Content']['Headers'].get('X-Classification') or ['?'])[0]
    sub = (m['Content']['Headers'].get('Subject') or ['?'])[0]
    print(f'[{cls}] {sub}')
"
```

There's also a test script that sends five emails covering all the intent labels:

```bash
bash test/send_test.sh
```

## Classification

Intent classification with five labels: `quote_request`, `booking_confirmation`, `invoice`, `spam`, `other`.

I went with intent because it maps directly to something useful -- routing decisions (send to sales, finance, spam folder, etc.). Sentiment or language detection would be harder to verify by eye and less immediately actionable for a mail pipeline.

Model is `llama3.2` (3B) via Ollama. Runs fine on a laptop CPU, follows simple constrained instructions well enough for this. If you want a different model, set `OLLAMA_MODEL` in `compose.yaml`.

## How the plugin works

The classifier hooks into `data_post` -- after the full message body has arrived, before it hits the queue. That's the right spot because the body is available and headers can still be modified before `smtp_forward` picks the message up in the `queue` hook.

Body parsing in Haraka isn't on by default. The plugin turns it on in the `mail` hook (`transaction.parse_body = 1`) so it's ready by the time `data_post` fires.

On failure (timeout, Ollama down, garbled response) the plugin logs a warning and stamps `X-Classification: unknown`. Mail always goes through -- losing messages because the classifier had a bad moment would be worse than forwarding something unclassified.

## Config

All env vars, nothing hardcoded. The entrypoint writes them into INI files at startup so you only need to update `compose.yaml`, no rebuild.

| Variable | Default | |
|---|---|---|
| `OLLAMA_MODEL` | `llama3.2` | any Ollama model tag |
| `OLLAMA_URL` | `http://ollama:11434` | |
| `CLASSIFY_TIMEOUT` | `30000` | ms per request |
| `UPSTREAM_HOST` | `mailhog` | |
| `UPSTREAM_PORT` | `1025` | |

## What I'd do next

The main scalability problem: every SMTP session waits synchronously for LLM inference before the DATA phase finishes. Under load that becomes a bottleneck fast. The fix is to decouple -- accept the message immediately, push to a queue (Redis streams or similar), classify async, re-inject with the header already set. The SMTP layer can then absorb bursts regardless of how long the model takes.

A few other things worth adding:
- Ollama supports grammar-constrained output which would make response parsing trivial and remove the `other` fallback for malformed replies
- A concurrency cap on in-flight LLM calls so a traffic spike doesn't hammer Ollama
- A proper test fixture: a handful of emails with known expected labels and a script that greps the MailHog API results
