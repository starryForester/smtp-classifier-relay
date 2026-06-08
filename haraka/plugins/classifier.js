'use strict';

const http = require('http');
const { URL } = require('url');

const VALID_LABELS = ['quote_request', 'booking_confirmation', 'invoice', 'spam', 'other'];

exports.register = function () {
  this.load_config();
  // parse_body must be set before the DATA phase, so hook into mail
  this.register_hook('mail', 'enable_body_parsing');
  this.register_hook('data_post', 'classify_message');
};

exports.load_config = function () {
  this.cfg = this.config.get('classifier.ini', 'ini', () => this.load_config());
};

exports.enable_body_parsing = function (next, connection) {
  connection.transaction.parse_body = 1;
  next();
};

exports.classify_message = function (next, connection) {
  const txn = connection.transaction;
  if (!txn) return next();

  const cfg     = (this.cfg && this.cfg.main) || {};
  const baseUrl = process.env.OLLAMA_URL || cfg.ollama_url || 'http://localhost:11434';
  const model   = cfg.model      || 'llama3.2';
  const timeout = parseInt(cfg.timeout, 10) || 30000;

  const subject  = txn.header.get('Subject') || '(no subject)';
  const bodyText = (txn.body && txn.body.bodytext) ? txn.body.bodytext.slice(0, 1500) : '';
  const content  = `Subject: ${subject}\n\n${bodyText}`;

  const plugin = this;

  this.call_ollama(baseUrl, model, content, timeout, function (err, label) {
    if (err) {
      // don't drop mail on classifier failure -- stamp unknown and move on
      connection.logwarn(plugin, `classification failed: ${err.message}`);
      label = 'unknown';
    }

    txn.remove_header('X-Classification');
    txn.add_header('X-Classification', label);
    connection.loginfo(plugin, `classified as: ${label}`);

    next();
  });
};

exports.call_ollama = function (baseUrl, model, content, timeout, callback) {
  const prompt =
    `Classify this email into exactly one of: ${VALID_LABELS.join(', ')}.\n\n` +
    `quote_request = asking for pricing or a proposal\n` +
    `booking_confirmation = confirming a reservation or appointment\n` +
    `invoice = a bill or payment request\n` +
    `spam = unsolicited or promotional mail\n` +
    `other = anything else\n\n` +
    `Email:\n${content}\n\n` +
    `Reply with only the category name. No explanation.`;

  const reqBody = JSON.stringify({ model, prompt, stream: false });

  let parsed;
  try {
    parsed = new URL(baseUrl);
  } catch (_) {
    return callback(new Error(`bad ollama_url: ${baseUrl}`));
  }

  const options = {
    hostname: parsed.hostname,
    port:     Number(parsed.port) || 11434,
    path:     '/api/generate',
    method:   'POST',
    headers: {
      'Content-Type':   'application/json',
      'Content-Length': Buffer.byteLength(reqBody),
    },
  };

  let buf = '';
  const req = http.request(options, function (res) {
    res.setEncoding('utf8');
    res.on('data', function (chunk) { buf += chunk; });
    res.on('end', function () {
      try {
        const json  = JSON.parse(buf);
        // strip trailing punctuation/whitespace the model sometimes adds
        const raw   = (json.response || '').trim().toLowerCase().replace(/[^a-z_]/g, '');
        const label = VALID_LABELS.includes(raw) ? raw : 'other';
        callback(null, label);
      } catch (e) {
        callback(new Error(`couldn't parse ollama response: ${e.message}`));
      }
    });
  });

  req.setTimeout(timeout, function () {
    req.destroy(new Error(`timed out after ${timeout}ms`));
  });

  req.on('error', callback);
  req.write(reqBody);
  req.end();
};
