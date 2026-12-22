// Joins the shared player and the TV page into public/tv/app.js, converted to
// what the browser of a 2018-2019 LG understands.
const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');
const acorn = require('acorn');

const root = path.join(__dirname, '..');
const files = ['tv/polyfills.js', 'public/js/common.js', 'public/js/player.js', 'tv/tv.js'];
const source = files.map(file => fs.readFileSync(path.join(root, file), 'utf8')).join('\n');
const { code } = esbuild.transformSync(source, { target: 'chrome53', charset: 'utf8', logLevel: 'error' });
// One thing the TV cannot read leaves the whole page blank, so it fails here instead.
acorn.parse(code, { ecmaVersion: 2016 });
fs.writeFileSync(path.join(root, 'public/tv/app.js'), code);
