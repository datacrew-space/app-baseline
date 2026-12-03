// BASE_PATH and NEXT_DIST let one fixture serve the same page at the root and under a prefix, from separate build folders.
export default {
  basePath: process.env.BASE_PATH || undefined,
  distDir: process.env.NEXT_DIST || ".next",
};
