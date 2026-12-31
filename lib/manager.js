'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const { StringDecoder } = require('node:string_decoder');
const timers = require('node:timers');

const ID = /^[a-f0-9-]{36}$/;
const ENV = /^[A-Za-z_][A-Za-z0-9_]*$/;
const LIMIT = 500;

function executable(value) {
    if (
        typeof value !== 'string' ||
        value.length > 1024 ||
        value.includes('\0') ||
        !(value === 'python3' || path.isAbsolute(value))
    ) {
        throw new Error('Interpreter must be python3 or an absolute executable path');
    }
    return value;
}

class Manager {
    constructor({ directory, defaultInterpreter = 'python3', encrypt, decrypt, logger = console, timerApi = timers }) {
        this.directory = directory;
        this.file = path.join(directory, 'scripts.json');
        this.defaultInterpreter = executable(defaultInterpreter);
        this.encrypt = encrypt;
        this.decrypt = decrypt;
        this.logger = logger;
        this.setTimeout = timerApi.setTimeout.bind(timerApi);
        this.clearTimeout = timerApi.clearTimeout.bind(timerApi);
        this.scripts = new Map();
        this.runs = new Map();
        this.queue = Promise.resolve();
        this.closing = false;
    }

    async init() {
        await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
        try {
            const data = JSON.parse(await fs.readFile(this.file, 'utf8'));
            if (data.version !== 1 || !Array.isArray(data.scripts)) {
                throw new Error('Unsupported script database');
            }
            for (const script of data.scripts) {
                if (!ID.test(script.id) || typeof script.source !== 'string' || !Array.isArray(script.env)) {
                    throw new Error('Invalid script record');
                }
                this.scripts.set(script.id, script);
            }
        } catch (error) {
            if (error.code !== 'ENOENT') {
                throw error;
            }
        }
    }

    serial(fn) {
        const task = this.queue.then(() => {
            if (this.closing) {
                throw new Error('Adapter is shutting down');
            }
            return fn();
        });
        this.queue = task.catch(() => {});
        return task;
    }

    async persist(next) {
        const temp = `${this.file}.${randomUUID()}.tmp`;
        try {
            await fs.writeFile(temp, JSON.stringify({ version: 1, scripts: [...next.values()] }, null, 2), {
                mode: 0o600,
                flag: 'wx',
            });
            await fs.rename(temp, this.file);
        } finally {
            await fs.rm(temp, { force: true }).catch(() => {});
        }
        this.scripts = next;
    }

    require(id) {
        if (!ID.test(id || '') || !this.scripts.has(id)) {
            throw new Error('Script not found');
        }
        return this.scripts.get(id);
    }

    status(id) {
        const run = this.runs.get(id);
        return run
            ? {
                  state: run.state,
                  pid:
                      run.child && ['running', 'starting', 'stopping'].includes(run.state)
                          ? run.child.pid || null
                          : null,
                  startedAt: run.startedAt,
                  endedAt: run.endedAt || null,
                  exitCode: run.exitCode ?? null,
                  signal: run.signal || null,
              }
            : { state: 'stopped', pid: null, startedAt: null, endedAt: null, exitCode: null, signal: null };
    }

    list() {
        return [...this.scripts.values()]
            .map(({ id, name, autostart, interpreter, revision }) => ({
                id,
                name,
                autostart,
                interpreter,
                revision,
                ...this.status(id),
            }))
            .sort((a, b) => a.name.localeCompare(b.name));
    }

    get(id) {
        const { env, ...script } = this.require(id);
        return {
            ...script,
            env: env.map(({ key, secret, value }) => ({ key, secret, stored: true, ...(secret ? {} : { value }) })),
            defaultInterpreter: this.defaultInterpreter,
        };
    }

    async save(input) {
        const old = input.id ? this.require(input.id) : null;
        if (old && old.revision !== input.revision) {
            throw new Error('Script was changed elsewhere. Reload before saving.');
        }
        const name = typeof input.name === 'string' ? input.name.trim() : '';
        // Control characters are explicitly forbidden in script names.
        // eslint-disable-next-line no-control-regex
        if (!name || name.length > 120 || /[\x00-\x1f]/.test(name)) {
            throw new Error('Enter a valid script name');
        }
        if ([...this.scripts.values()].some((s) => s.id !== old?.id && s.name === name)) {
            throw new Error('Script name already exists');
        }
        if (typeof input.source !== 'string' || Buffer.byteLength(input.source) > 1024 * 1024) {
            throw new Error('Script source exceeds 1 MiB or is invalid');
        }
        const interpreter = input.interpreter ? executable(input.interpreter) : '';
        if (!Array.isArray(input.env) || input.env.length > 100) {
            throw new Error('Invalid environment variables (max 100)');
        }
        const keys = new Set();
        const env = input.env.map((row) => {
            if (!ENV.test(row.key || '') || keys.has(row.key)) {
                throw new Error('Invalid or duplicate environment variable name');
            }
            keys.add(row.key);
            const previous = old?.env.find((e) => e.key === row.key);
            const secret = row.secret !== false;
            if (row.keep === true) {
                if (!previous) {
                    throw new Error(`No stored value for ${row.key}`);
                }
                const value = previous.secret ? this.decrypt(previous.value) : previous.value;
                return { key: row.key, secret, value: secret ? this.encrypt(value) : value };
            }
            if (typeof row.value !== 'string' || row.value.includes('\0') || row.value.length > 8192) {
                throw new Error('Invalid environment value');
            }
            return { key: row.key, secret, value: secret ? this.encrypt(row.value) : row.value };
        });
        const script = {
            id: old?.id || randomUUID(),
            revision: (old?.revision || 0) + 1,
            name,
            source: input.source,
            interpreter,
            autostart: input.autostart === true,
            env,
        };
        const next = new Map(this.scripts);
        next.set(script.id, script);
        await this.persist(next);
        return this.get(script.id);
    }

    async remove(id) {
        this.require(id);
        await this.stop(id);
        const next = new Map(this.scripts);
        next.delete(id);
        await this.persist(next);
        this.runs.delete(id);
        // Keep script working directory and user-generated data; do not silently delete it.
    }

    log(run, level, text) {
        // Redact configured secrets from ordinary log lines. Not a security sandbox.
        for (const secret of run.secrets) {
            if (secret) {
                text = text.split(secret).join('[REDACTED]');
            }
        }
        const entry = { id: ++run.logSequence, time: new Date().toISOString(), level, text: text.slice(0, 4000) };
        run.logs.push(entry);
        if (run.logs.length > LIMIT) {
            run.logs.shift();
        }
    }

    logs(id) {
        this.require(id);
        return this.runs.get(id)?.logs || [];
    }

    signal(run, signal) {
        if (!run.child?.pid) {
            return;
        }
        try {
            if (process.platform !== 'win32') {
                process.kill(-run.child.pid, signal);
            } else {
                run.child.kill(signal);
            }
        } catch (error) {
            if (error.code !== 'ESRCH') {
                this.log(run, 'system', `Could not stop process: ${error.code}`);
            }
        }
    }

    async start(id) {
        const script = this.require(id);
        if (['starting', 'running', 'stopping'].includes(this.status(id).state)) {
            throw new Error('Script is already active');
        }
        const cwd = path.join(this.directory, 'scripts', id);
        await fs.mkdir(cwd, { recursive: true, mode: 0o700 });
        const filename = path.join(cwd, 'script.py');
        const temp = `${filename}.${randomUUID()}.tmp`;
        try {
            await fs.writeFile(temp, script.source, { mode: 0o600, flag: 'wx' });
            await fs.rename(temp, filename);
        } finally {
            await fs.rm(temp, { force: true }).catch(() => {});
        }
        // Child programs intentionally inherit the service account's environment (including PATH).
        // Never mutate the adapter process environment; only the private child copy is changed.
        const env = { ...process.env };
        const secrets = [];
        for (const entry of script.env) {
            const value = entry.secret ? this.decrypt(entry.value) : entry.value;
            Object.defineProperty(env, entry.key, { value, enumerable: true, configurable: true, writable: true });
            if (entry.secret) {
                secrets.push(value);
            }
        }
        const interpreter = script.interpreter || this.defaultInterpreter;
        const run = {
            state: 'starting',
            logs: [],
            logSequence: 0,
            secrets: secrets.sort((a, b) => b.length - a.length),
            startedAt: new Date().toISOString(),
            child: null,
        };
        this.runs.set(id, run);
        this.log(run, 'system', `Starting ${interpreter}`);
        let resolveDone;
        run.done = new Promise((resolve) => {
            resolveDone = resolve;
        });
        const finish = (code, signal, error) => {
            if (run.endedAt) {
                return;
            }
            if (run.killTimer) {
                this.clearTimeout(run.killTimer);
            }
            run.exitCode = code;
            run.signal = signal;
            run.endedAt = new Date().toISOString();
            run.state = error || (!run.requestedStop && (code !== 0 || signal)) ? 'failed' : 'stopped';
            this.log(
                run,
                'system',
                error ? `Launch failed: ${error.code || error.message}` : `Exited: ${signal || code}`,
            );
            run.secrets = [];
            resolveDone();
        };
        try {
            run.child = spawn(interpreter, ['-u', filename], {
                cwd,
                env,
                shell: false,
                detached: process.platform !== 'win32',
                stdio: ['ignore', 'pipe', 'pipe'],
            });
        } catch (error) {
            finish(null, null, error);
            throw new Error(`Could not launch Python: ${error.code || error.message}`);
        }
        for (const [stream, level] of [
            [run.child.stdout, 'stdout'],
            [run.child.stderr, 'stderr'],
        ]) {
            const decoder = new StringDecoder('utf8');
            let pending = '',
                dropping = false;
            const consume = (chunk) => {
                const pieces = chunk.split('\n');
                for (let i = 0; i < pieces.length; i++) {
                    if (!dropping && pending.length + pieces[i].length <= 65536) {
                        pending += pieces[i];
                    } else {
                        pending = '';
                        dropping = true;
                    }
                    if (i < pieces.length - 1) {
                        this.log(run, level, dropping ? '[Oversized line omitted]' : pending.replace(/\r$/, ''));
                        pending = '';
                        dropping = false;
                    }
                }
            };
            stream.on('data', (chunk) => consume(decoder.write(chunk)));
            stream.on('end', () => {
                consume(decoder.end());
                if (pending || dropping) {
                    this.log(run, level, dropping ? '[Oversized line omitted]' : pending);
                }
            });
        }
        run.child.once('exit', () => {
            // Terminate ordinary descendants in the same process group as well.
            if (process.platform !== 'win32') {
                this.signal(run, 'SIGKILL');
            }
        });
        run.child.once('close', (code, signal) => finish(code, signal));
        await new Promise((resolve, reject) => {
            run.child.once('spawn', () => {
                run.state = 'running';
                resolve();
            });
            run.child.once('error', (error) => {
                finish(null, null, error);
                reject(new Error(`Could not launch Python: ${error.code || error.message}`));
            });
        });
        return this.status(id);
    }

    async stop(id) {
        this.require(id);
        const run = this.runs.get(id);
        if (!run || !['starting', 'running', 'stopping'].includes(run.state)) {
            return this.status(id);
        }
        if (run.state !== 'stopping') {
            run.requestedStop = true;
            run.state = 'stopping';
            this.signal(run, 'SIGTERM');
            run.killTimer = this.setTimeout(() => this.signal(run, 'SIGKILL'), 2500);
        }
        let timeout;
        try {
            await Promise.race([
                run.done,
                new Promise((_, reject) => {
                    timeout = this.setTimeout(() => reject(new Error('Process did not close; inspect the host')), 5000);
                }),
            ]);
        } finally {
            if (timeout) {
                this.clearTimeout(timeout);
            }
        }
        return this.status(id);
    }

    async shutdown() {
        this.closing = true;
        await this.queue;
        await Promise.allSettled([...this.scripts.keys()].map((id) => this.stop(id)));
    }

    async command(command, data = {}) {
        if (command === 'list') {
            return this.list();
        }
        if (command === 'get') {
            return this.get(data.id);
        }
        if (command === 'logs') {
            return this.logs(data.id);
        }
        return this.serial(async () => {
            switch (command) {
                case 'save':
                    return this.save(data);
                case 'delete':
                    await this.remove(data.id);
                    return true;
                case 'start':
                    return this.start(data.id);
                case 'stop':
                    return this.stop(data.id);
                case 'restart':
                    await this.stop(data.id);
                    return this.start(data.id);
                default:
                    throw new Error('Unknown command');
            }
        });
    }
}
module.exports = { Manager, executable };
