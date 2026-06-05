FROM node:20-alpine

RUN apk add --no-cache curl && \
    npm install -g Haraka

WORKDIR /app

COPY config/ ./config/
COPY plugins/ ./plugins/
COPY entrypoint.sh /entrypoint.sh

RUN chmod +x /entrypoint.sh

EXPOSE 2525

ENTRYPOINT ["/entrypoint.sh"]
