# Vendored @ffmpeg/ffmpeg 0.12.15 (ESM build)

Copied from `node_modules/@ffmpeg/ffmpeg/dist/esm` (MIT licence) with one change in
`classes.js`: a custom `classWorkerURL` is passed to `new Worker()` as is, instead of
through `new URL(classWorkerURL, import.meta.url)`, which Turbopack refuses to bundle
("Can't resolve <dynamic>") and which fails `next build`. Soocify never passes
`classWorkerURL`, so behaviour is unchanged. When upgrading @ffmpeg/ffmpeg, re-copy
dist/esm and re-apply the change, or drop this folder if upstream fixes it.

Second change, in `worker.js`: the runtime `import(coreURL)` of ffmpeg-core carries
`/* webpackIgnore: true */ /* turbopackIgnore: true */`, so the bundler leaves the URL
to the browser instead of failing on a dynamic import. `worker.d.ts` is left out: it
pulls in the webworker lib, which replaces the DOM types for the whole app.
