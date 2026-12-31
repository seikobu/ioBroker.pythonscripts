import { AdminConnection } from '@iobroker/socket-client';
import { basicSetup, EditorView } from 'codemirror';
import { python } from '@codemirror/lang-python';
import { oneDark } from '@codemirror/theme-one-dark';
import { EditorState } from '@codemirror/state';
import { keymap } from '@codemirror/view';
import { indentWithTab } from '@codemirror/commands';

const $ = (id) => document.getElementById(id);
let connection,
    selected = null,
    scripts = [],
    dirty = false,
    busy = false,
    online = false,
    loading = false;
let instance = '',
    envRows = [],
    hiddenLogs = new Set(),
    refreshBusy = false;
const makeState = (doc = '') =>
    EditorState.create({
        doc,
        extensions: [
            basicSetup,
            python(),
            oneDark,
            keymap.of([
                indentWithTab,
                {
                    key: 'Mod-s',
                    run: () => {
                        action(save);
                        return true;
                    },
                },
            ]),
            EditorView.updateListener.of((update) => {
                if (update.docChanged && !loading) {
                    changed();
                }
            }),
        ],
    });
const editor = new EditorView({ parent: $('editor'), state: makeState() });
function notice(message = '', error = false) {
    $('notice').hidden = !message;
    $('notice').textContent = message;
    $('notice').className = error ? 'error' : '';
}
function changed() {
    dirty = true;
    controls();
}
function controls() {
    const active = selected && scripts.find((s) => s.id === selected.id);
    const running = active && ['starting', 'running', 'stopping'].includes(active.state);
    $('dirty').textContent = dirty ? 'Unsaved changes' : '';
    $('new').disabled = !online || busy;
    $('instance').disabled = busy || !online;
    $('save').disabled = !online || busy || !selected || !dirty;
    $('start').disabled = !online || busy || !selected?.id || !!running;
    $('stop').disabled = !online || busy || !running || active.state === 'stopping';
    $('restart').disabled = !online || busy || !selected?.id;
    $('delete').disabled = !online || busy || !selected?.id;
    $('status').textContent = active ? active.state[0].toUpperCase() + active.state.slice(1) : 'Draft';
    $('status').className = `status ${active?.state || ''}`;
    $('processInfo').textContent = active?.pid
        ? `PID ${active.pid} · ${new Date(active.startedAt).toLocaleTimeString()}`
        : active?.endedAt
          ? `Exited ${new Date(active.endedAt).toLocaleTimeString()} · ${active.signal || (active.exitCode ?? '—')}`
          : '';
}
async function withTimeout(promise) {
    let timer;
    try {
        return await Promise.race([
            promise,
            new Promise((_, reject) => {
                timer = window.setTimeout(
                    () =>
                        reject(
                            new Error('Adapter request timed out. Check the instance, then reload before retrying.'),
                        ),
                    12000,
                );
            }),
        ]);
    } finally {
        window.clearTimeout(timer);
    }
}
async function rpc(command, data = {}, target = instance) {
    const access = await withTimeout(connection.getState(`${target}.access`));
    if (!access || typeof access.val !== 'string') {
        throw new Error('Administrator access required or adapter instance is offline.');
    }
    const reply = await withTimeout(connection.sendTo(target, command, { ...data, access: access.val }));
    if (!reply?.ok) {
        throw new Error(reply?.error || 'No response from the adapter. Is it running?');
    }
    return reply.data;
}
function action(fn) {
    if (busy) {
        return;
    }
    busy = true;
    notice();
    controls();
    return Promise.resolve()
        .then(fn)
        .catch((error) => notice(error.message || String(error), true))
        .finally(() => {
            busy = false;
            controls();
        });
}
function canLeave() {
    return !dirty || window.confirm('Discard unsaved script changes?');
}
function renderList() {
    const filter = $('filter').value.toLowerCase();
    const nodes = [];
    for (const script of scripts.filter((s) => s.name.toLowerCase().includes(filter))) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = `script-row${script.id === selected?.id ? ' selected' : ''}`;
        button.disabled = busy;
        button.title = `${script.name} (${script.state})`;
        const dot = document.createElement('span');
        dot.className = `dot ${script.state}`;
        const name = document.createElement('span');
        name.textContent = script.name;
        button.append(dot, name);
        button.onclick = () => {
            if (script.id !== selected?.id && canLeave()) {
                action(async () => load(await rpc('get', { id: script.id })));
            }
        };
        nodes.push(button);
    }
    $('list').replaceChildren(...nodes);
    $('count').textContent = scripts.length + (scripts.length === 1 ? ' script' : ' scripts');
}
function renderEnv() {
    $('env').replaceChildren(
        ...envRows.map((row, i) => {
            const wrap = document.createElement('div');
            wrap.className = 'env-row';
            const key = document.createElement('input');
            key.placeholder = 'VARIABLE_NAME';
            key.setAttribute('aria-label', 'Variable name');
            key.value = row.key;
            key.oninput = () => {
                if (row.key !== key.value && row.keep) {
                    row.keep = false;
                    value.placeholder = 'Enter value';
                }
                row.key = key.value;
                changed();
            };
            const value = document.createElement('input');
            value.type = row.secret ? 'password' : 'text';
            value.autocomplete = 'off';
            value.setAttribute('aria-label', 'Variable value');
            value.placeholder = row.keep ? 'Stored • leave unchanged' : 'Value';
            value.value = row.value;
            value.oninput = () => {
                row.value = value.value;
                row.keep = false;
                value.placeholder = 'Value';
                changed();
            };
            const label = document.createElement('label');
            label.className = 'check';
            const secret = document.createElement('input');
            secret.type = 'checkbox';
            secret.checked = row.secret;
            secret.onchange = () => {
                row.secret = secret.checked;
                value.type = row.secret ? 'password' : 'text';
                changed();
            };
            label.append(secret, 'Secret');
            const remove = document.createElement('button');
            remove.textContent = 'Remove';
            remove.onclick = () => {
                envRows.splice(i, 1);
                renderEnv();
                changed();
            };
            wrap.append(key, value, label, remove);
            return wrap;
        }),
    );
}
function showTab(tab) {
    for (const button of document.querySelectorAll('[data-tab]')) {
        button.setAttribute('aria-selected', String(button.dataset.tab === tab));
    }
    $('code').hidden = tab !== 'code';
    $('settings').hidden = tab !== 'settings';
    if (tab === 'code') {
        editor.requestMeasure();
    }
}
function load(script, isNew = false) {
    selected = script;
    loading = true;
    $('empty').hidden = !!script;
    $('detail').hidden = !script;
    if (script) {
        $('name').value = script.name;
        $('interpreter').value = script.interpreter || '';
        $('autostart').checked = script.autostart;
        $('defaultInterpreter').textContent = `Adapter default: ${
            script.defaultInterpreter || 'configured executable'
        }. Leave empty to inherit it, or enter python3 / an absolute path.`;
        envRows = (script.env || []).map((row) => ({
            key: row.key,
            secret: row.secret,
            keep: row.secret,
            value: row.value || '',
        }));
        editor.setState(makeState(script.source || ''));
        renderEnv();
        showTab('code');
    }
    dirty = isNew;
    loading = false;
    hiddenLogs.clear();
    $('logs').replaceChildren();
    renderList();
    controls();
    updateOutput().catch(() => {});
}
async function refresh() {
    const target = instance;
    const list = await rpc('list', {}, target);
    if (target !== instance) {
        return;
    }
    scripts = list;
    renderList();
    controls();
}
async function save() {
    if (!selected || !dirty) {
        return;
    }
    const old = selected;
    const form = {
        id: old.id,
        revision: old.revision,
        name: $('name').value,
        source: editor.state.doc.toString(),
        interpreter: $('interpreter').value.trim(),
        autostart: $('autostart').checked,
        env: envRows.map((r) => ({ ...r })),
    };
    // Keep editors disabled during async saves so no intervening edits are discarded.
    $('detail').inert = true;
    try {
        const saved = await rpc('save', form);
        const tab = document.querySelector('[data-tab][aria-selected=true]').dataset.tab;
        load(saved);
        showTab(tab);
        await refresh();
        notice('Saved.');
    } finally {
        $('detail').inert = false;
    }
}
async function run(command) {
    if (!selected?.id) {
        return;
    }
    if (dirty && command !== 'stop') {
        if (!window.confirm('Save changes before running?')) {
            return;
        }
        await save();
    }
    if (command === 'start' || command === 'restart') {
        hiddenLogs.clear();
    }
    await rpc(command, { id: selected.id });
    await refresh();
    await updateOutput();
}
function logKey(entry) {
    return JSON.stringify([entry.time, entry.id]);
}
let lastLogs = [];
async function updateOutput() {
    if (!selected?.id || !instance || !online) {
        return;
    }
    const id = selected.id,
        target = instance;
    const entries = await rpc('logs', { id }, target);
    if (id !== selected?.id || target !== instance) {
        return;
    }
    lastLogs = entries;
    const pre = $('logs'),
        scroll = pre.scrollTop;
    const nodes = entries.flatMap((entry) => {
        if (hiddenLogs.has(logKey(entry))) {
            return [];
        }
        const line = document.createElement('span');
        line.className = entry.level;
        line.textContent = `${new Date(entry.time).toLocaleTimeString()} [${entry.level}] ${entry.text}\n`;
        return [line];
    });
    pre.replaceChildren(...nodes);
    pre.scrollTop = $('follow').checked ? pre.scrollHeight : scroll;
}
async function connect() {
    try {
        const instances = await connection.getAdapterInstances('pythonscripts', true);
        $('instance').replaceChildren(
            ...instances.map((obj) => {
                const option = document.createElement('option');
                option.value = obj._id.replace(/^system\.adapter\./, '');
                option.textContent = option.value;
                return option;
            }),
        );
        if (!instances.length) {
            throw new Error('Add and enable a Python Scripts instance in ioBroker.');
        }
        instance = instances.some((obj) => obj._id === `system.adapter.${instance}`) ? instance : $('instance').value;
        $('instance').value = instance;
        online = true;
        $('connection').textContent = 'Connected';
        await refresh();
        notice();
        controls();
    } catch (error) {
        $('connection').textContent = 'Unavailable';
        notice(error.message, true);
        controls();
    }
}
$('new').onclick = () => {
    if (canLeave()) {
        load(
            {
                name: 'New script',
                source: '# Python script\nprint("Hello from ioBroker!")\n',
                env: [],
                interpreter: '',
                autostart: false,
            },
            true,
        );
    }
};
$('filter').oninput = renderList;
$('instance').onchange = () => {
    const next = $('instance').value;
    if (!canLeave()) {
        $('instance').value = instance;
        return;
    }
    action(async () => {
        instance = next;
        scripts = [];
        load(null);
        await refresh();
    });
};
for (const id of ['name', 'interpreter', 'autostart']) {
    $(id).addEventListener('input', changed);
}
$('add-env').onclick = () => {
    envRows.push({ key: '', value: '', secret: true, keep: false });
    renderEnv();
    changed();
};
$('save').onclick = () => action(save);
for (const command of ['start', 'stop', 'restart']) {
    $(command).onclick = () => action(() => run(command));
}
$('delete').onclick = () => {
    if (selected?.id && window.confirm('Delete this script and stop its process?')) {
        action(async () => {
            await rpc('delete', { id: selected.id });
            load(null);
            await refresh();
        });
    }
};
$('clear').onclick = () => {
    hiddenLogs = new Set(lastLogs.map(logKey));
    $('logs').replaceChildren();
};
for (const button of document.querySelectorAll('[data-tab]')) {
    button.onclick = () => showTab(button.dataset.tab);
}
window.addEventListener('beforeunload', (event) => {
    if (dirty) {
        event.preventDefault();
        event.returnValue = '';
    }
});
if (window.parent !== window) {
    window.parent.postMessage('iobLoaded', '*');
}
connection = new AdminConnection({
    name: 'Python Scripts',
    onReady: connect,
    onError: (error) => notice(String(error), true),
});
connection.registerConnectionHandler((connected) => {
    online = connected;
    $('connection').textContent = connected ? 'Connected' : 'Disconnected';
    controls();
});
const refreshTimer = window.setInterval(async () => {
    if (!online || busy || refreshBusy || !instance) {
        return;
    }
    refreshBusy = true;
    try {
        await refresh();
        await updateOutput();
    } catch (error) {
        notice(error.message, true);
    } finally {
        refreshBusy = false;
    }
}, 2000);

// The Admin tab is an iframe; cancel polling when it is hidden for navigation.
window.addEventListener('pagehide', (event) => {
    if (!event.persisted) {
        window.clearInterval(refreshTimer);
    }
});
