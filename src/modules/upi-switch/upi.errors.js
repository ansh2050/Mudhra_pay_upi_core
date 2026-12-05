'use strict';

class UpiSwitchError extends Error {
  constructor(code, message, httpStatus = 400) {
    super(message);
    this.name = 'UpiSwitchError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

module.exports = { UpiSwitchError };
