#!/bin/bash
# Send a handful of test emails that should trigger different classifications,
# then poll MailHog's API to show the X-Classification headers.
set -e

HOST="${SMTP_HOST:-localhost}"
PORT="${SMTP_PORT:-2525}"
MAILHOG="${MAILHOG_API:-http://localhost:8025}"

send() {
  local subject="$1"
  local body="$2"
  swaks \
    --to    "recipient@example.com" \
    --from  "sender@example.com"   \
    --server "${HOST}:${PORT}"     \
    --header "Subject: ${subject}" \
    --body   "${body}"             \
    --silent
  echo "  sent: ${subject}"
}

echo "=== Sending test messages to ${HOST}:${PORT} ==="

send "Request for pricing on bulk order" \
  "Hi, I would like to request a quote for 500 units of Widget Pro. Please send pricing and lead time."

send "Your reservation is confirmed — Grand Hotel" \
  "Dear Guest, we are pleased to confirm your reservation for 2 nights (15–17 Jul). Booking ref: GH-4892."

send "Invoice #INV-2024-0089 — Due 30 Jun" \
  "Please find attached invoice #INV-2024-0089 for consulting services rendered in May. Amount due: \$4,200."

send "Congratulations! You have been selected" \
  "You have been chosen to receive a FREE iPhone 15! Click here to claim your prize now!!!"

send "Team lunch on Friday?" \
  "Hey, are you free for lunch on Friday around noon? There is a new Thai place I want to try."

echo ""
echo "=== Waiting 10 s for LLM classification to complete... ==="
sleep 10

echo ""
echo "=== X-Classification results from MailHog ==="
# MailHog stores headers as arrays; grab the first value for each message.
curl -s "${MAILHOG}/api/v2/messages" | \
  python3 -c "
import sys, json
data = json.load(sys.stdin)
msgs = data.get('items', [])
if not msgs:
    print('No messages found — is MailHog running?')
    sys.exit(1)
for m in reversed(msgs):
    subj = (m['Content']['Headers'].get('Subject') or ['?'])[0]
    cls  = (m['Content']['Headers'].get('X-Classification') or ['(missing)'])[0]
    print(f'  [{cls:<22}]  {subj}')
"

echo ""
echo "Full message view: ${MAILHOG}"
