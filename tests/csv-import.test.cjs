const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
const source = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1]
    .replace(/^\s*import .*?;\s*$/gm, '')
    .replace(/\binit\(\);\s*$/, '');

// Execute the actual import handlers with in-memory Firestore and DOM substitutes.
function harness() {
    const batches = [];
    const records = [];
    const alerts = [];
    const nodes = new Map();
    let nextId = 0;
    let refreshes = 0;
    const node = (id) => {
        if (!nodes.has(id)) nodes.set(id, {
            value: '',
            classList: { add() {}, remove() {} },
            addEventListener() {},
            querySelectorAll: () => [],
        });
        return nodes.get(id);
    };
    const context = vm.createContext({
        console, URLSearchParams,
        initializeApp: () => ({}), getAuth: () => ({}), getFirestore: () => ({}),
        localStorage: { getItem: () => null },
        document: { getElementById: node, querySelectorAll: () => [], addEventListener() {} },
        location: { search: '', hash: '' },
        setTimeout: (fn) => fn(),
        alert: (message) => alerts.push(message),
        serverTimestamp: () => 'server-time',
        doc: (collection) => ({ collection, id: ++nextId }),
        writeBatch: () => {
            const pending = [];
            return {
                set: (reference, data) => pending.push({ reference, data }),
                commit: async () => {
                    assert.ok(pending.length <= 500, 'Firestore batch limit exceeded');
                    batches.push(pending.length);
                    records.push(...pending);
                },
            };
        },
        FileReader: class {
            readAsText(file) { this.onload({ target: { result: file.text } }); }
        },
    });
    vm.runInContext(source, context);
    context.refresh = () => { refreshes += 1; };
    vm.runInContext(`
        collections = { stores: 'stores', employees: 'employees' };
        fetchAllData = async () => refresh();
    `, context);
    return { context, node, batches, records, alerts, get refreshes() { return refreshes; } };
}

test('CSV import saves more than 500 rows without loss or duplicate writes', async () => {
    const h = harness();
    h.context.file = { text: 'name\n' + Array.from({ length: 901 }, (_, i) => `店舗${i}`).join('\n') };
    await vm.runInContext("importMasterFromCSV('stores', file)", h.context);
    assert.equal(h.records.length, 901);
    assert.equal(new Set(h.records.map((record) => record.data.name)).size, 901);
    assert.ok(h.batches.length > 1);
    assert.ok(h.records.every((record) => record.data.createdAt === 'server-time'));
    assert.match(h.alerts.at(-1), /901件/);
    assert.equal(h.refreshes, 1);
});

test('pasted employee rows keep valid rows and report skipped rows', async () => {
    const h = harness();
    const rows = Array.from({ length: 901 }, (_, i) =>
        `姓${i},名,セイ,メイ,${i},staff@example.invalid,店舗,クルー,1234,1090,,`);
    h.node('csv-data').value = [...rows, 'invalid'].join('\n');
    vm.runInContext('setupEventListeners()', h.context);
    await h.node('bulk-import-form').onsubmit({ preventDefault() {} });
    assert.equal(h.records.length, 901);
    assert.ok(h.batches.length > 1);
    assert.ok(h.records.every((record) => record.data.hourly_wage === 1090));
    assert.match(h.alerts.at(-1), /901件登録.*1件.*スキップ/);
    assert.equal(h.refreshes, 1);
});

test('pasted input with no valid employees does not write records', async () => {
    const h = harness();
    h.node('csv-data').value = 'invalid';
    vm.runInContext('setupEventListeners()', h.context);
    await h.node('bulk-import-form').onsubmit({ preventDefault() {} });
    assert.equal(h.records.length, 0);
    assert.equal(h.batches.length, 0);
    assert.match(h.alerts.at(-1), /有効なデータが見つかりません/);
});
