'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Manager, executable } = require('../lib/manager');
const { execFileSync } = require('node:child_process');
const python = execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', 'import sys; print(sys.executable)'], { encoding:'utf8' }).trim();

const wait = async (fn, limit=7000) => {
    const start = Date.now();
    while (!fn()) {
        if (Date.now()-start > limit) throw new Error('Timed out');
        await new Promise(resolve => setTimeout(resolve, 25));
    }
};
async function setup(t, config = {}) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'python-scripts-'));
    const opts = {directory, defaultInterpreter: python, encrypt: value => Buffer.from(value).toString('base64'), decrypt: value => Buffer.from(value,'base64').toString(), ...config};
    const m = new Manager(opts);
    await m.init();
    t.after(async () => { await m.shutdown(); await fs.rm(directory,{recursive:true,force:true}); });
    return {m, opts, directory};
}
const draft = (extra={}) => ({name:'Test', source:'print("hello")', interpreter:'', env:[], autostart:false, ...extra});
test('persists scripts, revisions and masked environment; explicit empty value supported', async t => {
    const {m,opts,directory} = await setup(t);
    const script = await m.command('save',draft({env:[{key:'BOT_TOKEN',secret:true,value:'very-secret'},{key:'EMPTY',secret:false,value:''}]}));
    assert.equal(script.env[0].stored,true);
    assert.equal(script.env[0].value,undefined);
    assert.ok(!(await fs.readFile(path.join(directory,'scripts.json'),'utf8')).includes('very-secret'));
    const m2 = new Manager(opts); await m2.init();
    assert.equal(m2.get(script.id).source,'print("hello")');
    const changed = await m2.command('save',{...script,env:[{key:'BOT_TOKEN',keep:true,secret:true}]});
    assert.equal(changed.revision,2);
    await assert.rejects(m2.command('save',{...script,env:[]}),/changed elsewhere/);
    await m2.shutdown();
});
test('runs Python with environment and redacts secret in both streams', async t => {
    const {m} = await setup(t);
    const script = await m.command('save',draft({interpreter:python,source:'import os,sys\nprint(os.environ["PUBLIC"])\nprint(os.environ["TOKEN"], file=sys.stderr)\n',env:[{key:'PUBLIC',value:'working',secret:false},{key:'TOKEN',value:'test-private-token',secret:true}]}));
    await m.command('start',{id:script.id});
    await wait(()=>m.status(script.id).endedAt);
    assert.equal(m.status(script.id).exitCode,0);
    assert.equal(m.status(script.id).state,'stopped');
    assert.ok(m.logs(script.id).some(x=>x.level==='stdout'&&x.text==='working'));
    assert.ok(m.logs(script.id).some(x=>x.level==='stderr'&&x.text==='[REDACTED]'));
    assert.ok(!JSON.stringify(m.logs(script.id)).includes('test-private-token'));
});
test('fails on invalid interpreter and reports nonzero exit', async t => {
    const {m,directory} = await setup(t);
    const bad = await m.command('save',draft({interpreter:path.join(directory, 'missing-python')}));
    await assert.rejects(m.command('start',{id:bad.id}),/ENOENT/);
    assert.equal(m.status(bad.id).state,'failed');
    const updated = await m.command('save',{...bad,source:'raise RuntimeError("test failure")',interpreter:python,env:[]});
    await m.command('start',{id:updated.id});
    await wait(()=>m.status(updated.id).endedAt);
    assert.equal(m.status(updated.id).exitCode,1);
    assert.equal(m.status(updated.id).state,'failed');
});
test('prevents duplicate start, restarts, stops and deletes', async t => {
    const {m} = await setup(t);
    const script = await m.command('save',draft({source:'import time\nprint("ready")\nwhile True: time.sleep(0.1)'}));
    await m.command('start',{id:script.id});
    const pid = m.status(script.id).pid;
    await assert.rejects(m.command('start',{id:script.id}),/already active/);
    await m.command('restart',{id:script.id});
    assert.notEqual(m.status(script.id).pid,pid);
    await m.command('stop',{id:script.id});
    assert.equal(m.status(script.id).state,'stopped');
    await m.command('delete',{id:script.id});
    assert.equal(m.list().length,0);
});
test('forces termination when Python ignores SIGTERM', {skip: process.platform === 'win32'}, async t => {
    const {m} = await setup(t);
    const script = await m.command('save',draft({source:'import signal,time\nsignal.signal(signal.SIGTERM,signal.SIG_IGN)\nprint("ready")\nwhile True: time.sleep(0.1)'}));
    await m.command('start',{id:script.id});
    await wait(()=>m.logs(script.id).some(x=>x.text==='ready'));
    await m.command('stop',{id:script.id});
    assert.equal(m.status(script.id).signal,'SIGKILL');
    assert.equal(m.status(script.id).state,'stopped');
});
test('rejects invalid names, paths, duplicates and environment keys', async t => {
    const {m} = await setup(t);
    assert.throws(()=>executable('python3; echo hey'),/absolute/);
    await assert.rejects(m.command('save',draft({env:[{key:'bad key',value:'x'}]})),/environment/);
    await assert.rejects(m.command('save',draft({env:[{key:'X',value:'x'},{key:'X',value:'y'}]})),/duplicate/);
    await m.command('save',draft());
    await assert.rejects(m.command('save',draft()),/already exists/);
    await assert.rejects(m.command('get',{id:'../../etc/passwd'}),/not found/);
});
test('shutdown stops all active children', async t => {
    const {m} = await setup(t);
    for (const name of ['One','Two']) {
        const s = await m.command('save',draft({name,source:'import time\nwhile True: time.sleep(1)'}));
        await m.command('start',{id:s.id});
    }
    await m.shutdown();
    assert.ok(m.list().every(s=>s.state==='stopped'));
});
