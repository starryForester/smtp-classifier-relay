'use strict';

exports.register = function () {
    this.register_hook('rcpt', 'allow');
};

exports.allow = function (next) {
    next(OK);
};
