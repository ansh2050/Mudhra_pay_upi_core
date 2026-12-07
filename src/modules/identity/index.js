'use strict';

const { IdentityError } = require('./identity.errors');
const identityService = require('./identity.service');
const identityRoutes = require('./identity.routes');
const { authMiddleware, requireRole } = require('../../middlewares/auth.middleware');

module.exports = {
  identityService,
  IdentityError,
  authMiddleware,
  requireRole,
  identityRoutes,
};
