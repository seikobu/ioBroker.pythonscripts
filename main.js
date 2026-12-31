'use strict';
const utils = require('@iobroker/adapter-core');
const { randomBytes, timingSafeEqual } = require('node:crypto');
const { Manager } = require('./lib/manager');

class PythonScripts extends utils.Adapter {
    constructor(options = {}) {
        super({ ...options, name: 'pythonscripts' });
        this.on('ready', () => this.onReady());
        this.on('message', (message) => this.onMessage(message));
        this.on('unload', (callback) => {
            (this.manager?.shutdown() || Promise.resolve())
                .catch((error) => this.log.warn(error.message))
                .finally(callback);
        });
    }
    async onReady() {
        try {
            this.manager = new Manager({
                directory: utils.getAbsoluteInstanceDataDir(this),
                defaultInterpreter: this.config.defaultInterpreter || 'python3',
                encrypt: (value) => this.encrypt(value),
                decrypt: (value) => this.decrypt(value),
                logger: this.log,
                timerApi: this,
            });
            await this.manager.init();
            // The token is readable only by the ioBroker administrator user/group.
            // A generic sendTo permission alone must not grant code execution.
            this.access = randomBytes(32).toString('hex');
            await this.setObjectAsync('access', {
                type: 'state',
                common: { name: 'Administrative access token', type: 'string', role: 'text', read: true, write: false },
                native: {},
                acl: {
                    owner: 'system.user.admin',
                    ownerGroup: 'system.group.administrator',
                    object: 0x660,
                    state: 0x660,
                },
            });
            await this.setStateAsync('access', { val: this.access, ack: true });
            this.isReady = true;
            for (const script of this.manager.list().filter((script) => script.autostart)) {
                if (this.manager.closing) {
                    break;
                }
                try {
                    await this.manager.command('start', { id: script.id });
                } catch (error) {
                    this.log.warn(`Autostart failed for ${script.name}: ${error.message}`);
                }
            }
        } catch (error) {
            this.log.error(`Cannot initialize Python Scripts: ${error.message}`);
            this.isReady = false;
        }
    }
    async onMessage(message) {
        if (!message || !message.callback) {
            return;
        }
        let reply;
        try {
            // The Admin socket mediates requests. Do not expose a standalone HTTP API.
            if (!/^system\.adapter\.admin\.\d+$/.test(message.from)) {
                throw new Error('Only ioBroker Admin may manage Python scripts');
            }
            if (!this.isReady) {
                throw new Error('Python Scripts is not ready');
            }
            const { access, ...data } = message.message || {};
            if (
                typeof access !== 'string' ||
                Buffer.byteLength(access) !== 64 ||
                !timingSafeEqual(Buffer.from(access), Buffer.from(this.access))
            ) {
                throw new Error('Administrator access required');
            }
            reply = { ok: true, data: await this.manager.command(message.command, data) };
        } catch (error) {
            reply = { ok: false, error: error.message };
        }
        this.sendTo(message.from, message.command, reply, message.callback);
    }
}
if (module.parent) {
    module.exports = (options) => new PythonScripts(options);
} else {
    new PythonScripts();
}
