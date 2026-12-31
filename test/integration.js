'use strict';
const path = require('node:path');
const { tests } = require('@iobroker/testing');
// Use a released controller rather than the moving development dist-tag.
tests.integration(path.join(__dirname, '..'), { controllerVersion: '8.0.2' });
