// Installs the test-only module resolver (see test-resolver.mjs).
// Loaded via `node --import` from the `test` script.
import { register } from 'node:module'
register('./test-resolver.mjs', import.meta.url)
