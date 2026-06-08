'use strict';
const net = require('net');
const { Writable } = require('stream');

exports.register = function () {
    this.load_config();
    this.register_hook('queue', 'forward');
};

exports.load_config = function () {
    this.cfg = this.config.get('smtp_forward.ini', 'ini', () => this.load_config());
};

exports.forward = function (next, connection) {
    const txn  = connection.transaction;
    if (!txn) return next();

    const cfg  = (this.cfg && this.cfg.main) || {};
    const host = cfg.host || 'localhost';
    const port = parseInt(cfg.port, 10) || 25;
    const self = this;

    const from  = txn.mail_from ? (txn.mail_from.address() || '') : '';
    const rcpts = (txn.rcpt_to || []).map(r => r.address());

    if (!rcpts.length) {
        connection.logerror(self, 'no recipients, dropping');
        return next(DENY);
    }

    const chunks = [];
    let called = false;
    function done_once(code, msg) {
        if (called) return;
        called = true;
        next(code, msg);
    }

    const sink = new Writable({
        write(chunk, enc, cb) {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, enc));
            cb();
        },
        final(cb) {
            cb();
            self.relay_to(host, port, from, rcpts, Buffer.concat(chunks), connection, done_once);
        }
    });
    sink.on('error', e => { connection.logerror(self, 'stream: ' + e.message); done_once(DENYSOFT); });
    txn.message_stream.pipe(sink);
};

exports.relay_to = function (host, port, from, rcpts, body, conn, done) {
    const self    = this;
    const pending = [...rcpts];
    const sock    = net.createConnection(port, host);
    let   ibuf    = '';
    let   phase   = 'banner';
    let   settled = false;

    function finish(code, msg) {
        if (settled) return;
        settled = true;
        sock.destroy();
        done(code, msg);
    }

    function cmd(line) {
        sock.write(line + '\r\n');
    }

    sock.setTimeout(30000, () => {
        conn.logerror(self, `timeout connecting to ${host}:${port}`);
        finish(DENYSOFT);
    });

    sock.on('error', e => {
        conn.logerror(self, `${host}:${port} — ${e.message}`);
        finish(DENYSOFT);
    });

    sock.on('data', raw => {
        ibuf += raw.toString();
        let idx;
        while ((idx = ibuf.indexOf('\r\n')) !== -1) {
            const line = ibuf.slice(0, idx);
            ibuf = ibuf.slice(idx + 2);

            if (!line || line.charAt(3) === '-') continue; // blank or multi-line continuation

            const code = parseInt(line, 10);

            if (code >= 500) { conn.logerror(self, `upstream rejected: ${line}`); finish(DENY);      return; }
            if (code >= 400) { conn.logerror(self, `upstream tempfail: ${line}`); finish(DENYSOFT);  return; }

            switch (phase) {
                case 'banner':
                    if (code === 220) { phase = 'ehlo'; cmd('EHLO smtp-relay.local'); }
                    break;
                case 'ehlo':
                    if (code === 250) { phase = 'mail'; cmd(`MAIL FROM:<${from}>`); }
                    break;
                case 'mail':
                    if (code === 250) { phase = 'rcpt'; cmd(`RCPT TO:<${pending.shift()}>`); }
                    break;
                case 'rcpt':
                    if (code === 250) {
                        if (pending.length) { cmd(`RCPT TO:<${pending.shift()}>`); break; }
                        phase = 'data';
                        cmd('DATA');
                    }
                    break;
                case 'data':
                    if (code === 354) {
                        // normalise to CRLF, then dot-stuff lines that start with '.'
                        const text    = body.toString().replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n/g, '\r\n');
                        const stuffed = text.split('\r\n').map(l => l.charAt(0) === '.' ? '.' + l : l).join('\r\n');
                        sock.write(stuffed + '\r\n.\r\n');
                        phase = 'quit';
                    }
                    break;
                case 'quit':
                    if (code === 250) { cmd('QUIT'); phase = 'done'; }
                    break;
                case 'done':
                    if (code === 221) {
                        conn.loginfo(self, `forwarded to ${host}:${port}`);
                        finish(OK);
                    }
                    break;
            }
        }
    });
};
