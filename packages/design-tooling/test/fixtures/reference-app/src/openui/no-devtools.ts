// @openuidev/react-lang (1.1.1) mounts a floating devtools badge on every development page as a
// side effect of being imported. The badge brings its own fonts and colours, which are styles from
// outside the tokens. It skips the mount when this flag is already set, so this module has to be
// imported before anything that imports react-lang: main.tsx imports it first.
(globalThis as Record<symbol, unknown>)[Symbol.for("openui.devtools.autoMount")] = true;

export {};
