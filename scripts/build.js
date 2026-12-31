'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const esbuild = require('esbuild');

async function build() {
    const result = await esbuild.build({
        entryPoints: ['admin-src/tab.js'],
        bundle: true,
        minify: true,
        outfile: 'admin/tab.js',
        legalComments: 'linked',
        metafile: true,
    });
    const packages = new Set();
    for (const input of Object.keys(result.metafile.inputs)) {
        if (!input.startsWith('node_modules/')) {
            continue;
        }
        const parts = input.split('/');
        packages.add(parts.slice(0, parts[1].startsWith('@') ? 3 : 2).join('/'));
    }
    const notices = [];
    for (const directory of [...packages].sort()) {
        const pkg = JSON.parse(await fs.readFile(path.join(directory, 'package.json'), 'utf8'));
        const files = (await fs.readdir(directory)).filter((name) => /^(LICENSE|LICENCE|NOTICE)(\.|$)/i.test(name));
        if (!files.length) {
            throw new Error(`Missing licence notice for bundled dependency ${pkg.name}`);
        }
        notices.push(
            `${pkg.name} ${pkg.version}\n${(
                await Promise.all(files.map((name) => fs.readFile(path.join(directory, name), 'utf8')))
            ).join('\n')}`,
        );
    }
    await fs.writeFile('admin/THIRD_PARTY_NOTICES.txt', notices.join(`\n\n${'='.repeat(72)}\n\n`));
}
build().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
