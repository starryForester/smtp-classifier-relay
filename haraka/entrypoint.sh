#!/bin/sh
set -e

cat > /app/config/smtp_forward.ini << EOF
[main]
host=${UPSTREAM_HOST:-mailhog}
port=${UPSTREAM_PORT:-1025}
EOF

cat > /app/config/classifier.ini << EOF
[main]
ollama_url=${OLLAMA_URL:-http://localhost:11434}
model=${OLLAMA_MODEL:-llama3.2}
timeout=${CLASSIFY_TIMEOUT:-30000}
EOF

exec haraka -c /app
