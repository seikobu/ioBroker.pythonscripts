import config from '@iobroker/eslint-config';

export default [
    ...config,
    // Existing JavaScript is checked by lint; JSDoc migration is incremental.
    { rules: { 'jsdoc/require-jsdoc': 'off' } },
    { ignores: ['admin/tab.js', 'node_modules/**', 'test/**/*.js', 'eslint.config.mjs'] },
    {
        files: ['admin-src/**/*.js'],
        languageOptions: {
            sourceType: 'module',
            globals: {
                window: 'readonly', document: 'readonly', console: 'readonly',
                setTimeout: 'readonly', clearTimeout: 'readonly', setInterval: 'readonly', clearInterval: 'readonly',
            },
        },
    },
];
