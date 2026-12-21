// Learn more https://docs.expo.io/guides/customizing-metro
const { getDefaultConfig } = require('expo/metro-config');

/** @type {import('expo/metro-config').MetroConfig} */
const config = getDefaultConfig(__dirname);

// expo-sqlite on web runs SQLite as WebAssembly: Metro must serve .wasm files as assets.
config.resolver.assetExts.push('wasm');

// Cross-origin isolation headers from the expo-sqlite web setup guide. They enable
// SharedArrayBuffer, which expo-sqlite's *Sync calls need on web. This app only uses
// the *Async calls, so it does not depend on them. Dev server only: a deployed web
// build that uses *Sync calls needs the same two headers set by the web host.
config.server.enhanceMiddleware = (middleware) => {
  return (req, res, next) => {
    res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    middleware(req, res, next);
  };
};

module.exports = config;
