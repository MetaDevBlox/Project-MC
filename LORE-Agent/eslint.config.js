// Correctness linting for a long-running autonomous agent.
//
// The motivating incident: `ReferenceError: action is not defined` inside a reflex
// interval reached a live run. Because the callback is async, the throw became a
// rejected promise that the safety net contained — the process survived and the
// UNSTICK reflex was simply dead from then on. No crash, no symptom, no test failure.
// That is the characteristic failure shape of this codebase: subsystems fail SILENTLY
// and keep running, so a linter that catches undefined identifiers is worth more here
// than in an ordinary app where the same bug would be an obvious stack trace.
//
// Deliberately not a style guide. Every rule below catches a real defect class; none
// of them argue about formatting.

import js from '@eslint/js';
import globals from 'globals';

export default [
    {
        // Generated, vendored, or third-party — not ours to lint.
        ignores: ['node_modules/**', 'public/**', 'viewer/dist/**', 'memory/**', 'skills/**']
    },
    js.configs.recommended,
    {
        files: ['**/*.js', '**/*.mjs'],
        languageOptions: {
            ecmaVersion: 2023,
            sourceType: 'module',
            globals: { ...globals.node }
        },
        rules: {
            // THE rule this was installed for.
            'no-undef': 'error',

            // An unused binding is usually a half-finished edit — exactly the shape of
            // the bug above, where the *other* half of the rename was left behind.
            // Args are allowed to be unused after a used one (callback signatures);
            // a leading underscore marks a deliberate discard.
            'no-unused-vars': ['error', {
                args: 'after-used',
                argsIgnorePattern: '^_',
                varsIgnorePattern: '^_',
                caughtErrors: 'none'   // `catch {}` with an ignored error is idiomatic here
            }],

            // The executor is one 24-case switch; a missing `break` would silently run
            // the wrong action, which is close to unfindable from a behaviour log.
            'no-fallthrough': 'error',

            // The mind and body are `while (true)` loops by design.
            'no-constant-condition': ['error', { checkLoops: false }],

            // Real-defect rules that cost nothing to keep on.
            'no-unreachable': 'error',
            'no-dupe-keys': 'error',
            'no-dupe-args': 'error',
            'no-duplicate-case': 'error',
            'no-self-compare': 'error',
            'no-unsafe-optional-chaining': 'error',
            'valid-typeof': 'error',

            // Off: cannot see cross-function mutation, so it flags every
            // `while (flag)` loop whose flag is set by another function —
            // acquireBotControl waits on markBodyBusy() exactly this way. Both
            // occurrences in this repo were false positives.
            'no-unmodified-loop-condition': 'off',

            // Off deliberately: `new Promise(r => setTimeout(r, ms))` is the sleep
            // idiom used throughout, and the returned Timeout handle is harmless.
            'no-promise-executor-return': 'off'
        }
    },
    {
        // The agent-cam client runs in the browser and is bundled by webpack.
        files: ['viewer/**/*.cjs', 'viewer/**/*.js'],
        languageOptions: {
            sourceType: 'commonjs',
            globals: { ...globals.browser, ...globals.node }
        }
    }
];
