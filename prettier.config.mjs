import prettierConfig from '@iobroker/eslint-config/prettier.config.mjs';

export default {
    ...prettierConfig,
    singleQuote: true,
    tabWidth: 4,
    printWidth: 120,
    trailingComma: 'all',
    arrowParens: 'always',
};
