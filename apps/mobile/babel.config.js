module.exports = (api) => {
  api.cache.using(() => process.env.NODE_ENV);
  return {
    presets: ['babel-preset-expo'],
    // Metro can load a module later with `import()`. Jest only knows `require()`.
    env: { test: { plugins: ['@babel/plugin-transform-dynamic-import'] } },
  };
};
