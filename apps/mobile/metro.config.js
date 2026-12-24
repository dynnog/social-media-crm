// Finds the workspace by itself: it watches the other packages, and resolves each one's
// dependencies as pnpm installed them. So this app has its own React, apart from apps/web.
const { getDefaultConfig } = require('expo/metro-config');

module.exports = getDefaultConfig(__dirname);
