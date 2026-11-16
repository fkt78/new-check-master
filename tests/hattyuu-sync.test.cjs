const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
const source = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1]
    .replace(/^\s*import .*?;\s*$/gm, '')
    .replace(/\binit\(\);\s*$/, '');

// 2つのデータベースをメモリ上の Map で置き換えて、実際の保存処理を動かす。
function harness({ nc = {}, hattyuu = {} } = {}) {
    const stores = { nc: new Map(), hattyuu: new Map() };
    const alerts = [];
    const confirms = [];
    let nextId = 0;
    const key = (colRef, id) => `${colRef.name}/${id}`;
    const seed = (dbName, data) => Object.entries(data).forEach(([col, docs]) =>
        Object.entries(docs).forEach(([id, value]) => stores[dbName].set(`${col}/${id}`, { ...value })));
    seed('nc', nc); seed('hattyuu', hattyuu);
    const colOf = (dbName, name) => ({ dbName, name });
    const context = vm.createContext({
        console: { ...console, error() {} }, URLSearchParams,
        initializeApp: (config, name) => ({ name: name || 'nc' }),
        getAuth: () => ({}),
        getFirestore: (app) => ({ dbName: app.name === 'hattyuu' ? 'hattyuu' : 'nc' }),
        localStorage: { getItem: () => 'general-master-data' },
        document: { getElementById: () => ({ value: '', textContent: '', disabled: false, classList: { add() {}, remove() {} }, addEventListener() {}, querySelectorAll: () => [] }), querySelectorAll: () => [], addEventListener() {} },
        location: { search: '', hash: '' },
        setTimeout: (fn) => fn(),
        alert: (message) => alerts.push(message),
        confirm: (message) => { confirms.push(message); return true; },
        serverTimestamp: () => 'server-time',
        collection: (db, ...segments) => colOf(db.dbName, segments.at(-1)),
        doc: (colRef, id) => ({ colRef, id: id || `auto${++nextId}` }),
        getDocs: async (colRef) => ({
            docs: [...stores[colRef.dbName].entries()]
                .filter(([k]) => k.startsWith(colRef.name + '/'))
                .map(([k, v]) => ({ id: k.split('/')[1], data: () => ({ ...v }) })),
        }),
        setDoc: async (ref, data, options) => {
            const map = stores[ref.colRef.dbName]; const k = key(ref.colRef, ref.id);
            map.set(k, options && options.merge ? { ...(map.get(k) || {}), ...data } : { ...data });
        },
        updateDoc: async (ref, data) => {
            const map = stores[ref.colRef.dbName]; const k = key(ref.colRef, ref.id);
            assert.ok(map.has(k), `updateDoc on missing ${k}`);
            map.set(k, { ...map.get(k), ...data });
        },
        deleteDoc: async (ref) => { stores[ref.colRef.dbName].delete(key(ref.colRef, ref.id)); },
        writeBatch: () => {
            const ops = [];
            return {
                set: (ref, data) => ops.push(() => stores[ref.colRef.dbName].set(key(ref.colRef, ref.id), { ...data })),
                delete: (ref) => ops.push(() => stores[ref.colRef.dbName].delete(key(ref.colRef, ref.id))),
                commit: async () => ops.forEach((op) => op()),
            };
        },
        FileReader: class { readAsText(file) { this.onload({ target: { result: file.text } }); } },
    });
    vm.runInContext(source, context);
    vm.runInContext(`
        collections = { stores: collection(db, 'stores'), employees: collection(db, 'employees') };
        fetchAllData = async () => {};
    `, context);
    const all = (dbName, col) => [...stores[dbName].entries()].filter(([k]) => k.startsWith(col + '/')).map(([k, v]) => ({ id: k.split('/')[1], ...v }));
    return { context, stores, alerts, confirms, all };
}

const run = (h, code) => vm.runInContext(code, h.context);

test('従業員の項目を発注側の項目名・型に変換する', () => {
    const h = harness();
    const out = run(h, `toHattyuuData('employees', { lastName: '山田', lastName_kana: 'ヤマダ', firstName_kana: 'ハルカ', hourly_wage: 1143, retirementDate: '', supervisorIds: ['x'], hattyuuId: 'h1' })`);
    assert.deepEqual({ ...out }, { lastName: '山田', retirementDate: '', hourly_wage: '1143', lastNameKana: 'やまだ', firstNameKana: 'はるか' });
});

test('渡していない項目は発注側へ書かない（部分更新）', () => {
    const h = harness();
    assert.deepEqual({ ...run(h, `toHattyuuData('employees', { role: 'クルー' })`) }, { role: 'クルー' });
    assert.deepEqual({ ...run(h, `toHattyuuData('employees', { hourly_wage: null })`) }, { hourly_wage: '' });
});

test('編集は紐づけ先の発注側登録だけを更新し、ほかの項目は残す', async () => {
    const h = harness({
        nc: { employees: { n1: { lastName: '山田', employeeId: '100', role: 'サポーター', hattyuuId: 'h9' } } },
        hattyuu: { employees: { h9: { lastName: '山田', employeeId: '100', role: 'サポーター', lastNameKana: 'やまだ' } } },
    });
    const result = await run(h, `hattyuuUpdate('employees', { id: 'n1', lastName: '山田', employeeId: '100', role: 'サポーター', hattyuuId: 'h9' }, { role: 'クルー', store: '本部' })`);
    assert.equal(result, 'updated');
    assert.deepEqual(h.all('hattyuu', 'employees'), [{ id: 'h9', lastName: '山田', employeeId: '100', role: 'クルー', lastNameKana: 'やまだ', store: '本部' }]);
});

test('紐づけが未記録でも社員番号で相手を見つけ、紐づけを記録する', async () => {
    const h = harness({
        nc: { employees: { n1: { lastName: '山田', employeeId: '100' } } },
        hattyuu: { employees: { h9: { lastName: '山田', employeeId: '100' }, h8: { lastName: '別人', employeeId: '200' } } },
    });
    await run(h, `hattyuuUpdate('employees', { id: 'n1', lastName: '山田', employeeId: '100' }, { role: 'クルー' })`);
    assert.equal(h.stores.hattyuu.get('employees/h9').role, 'クルー');
    assert.equal(h.stores.hattyuu.get('employees/h8').role, undefined);
    assert.equal(h.stores.nc.get('employees/n1').hattyuuId, 'h9');
});

test('同期しない登録（hattyuuSync:false）は発注側に書かない', async () => {
    const h = harness({ nc: { employees: { n1: { lastName: '旧', employeeId: '100', hattyuuSync: false } } }, hattyuu: { employees: { h9: { employeeId: '100', role: '外注業者' } } } });
    const result = await run(h, `hattyuuUpdate('employees', { id: 'n1', employeeId: '100', hattyuuSync: false }, { role: 'トレーニー' })`);
    assert.equal(result, 'skip');
    assert.equal(h.stores.hattyuu.get('employees/h9').role, '外注業者');
});

test('発注側に同じ社員番号が複数あるときは書き込まずにエラーにする', async () => {
    const h = harness({ hattyuu: { employees: { a: { employeeId: '100' }, b: { employeeId: '100' } } } });
    await assert.rejects(() => run(h, `hattyuuUpdate('employees', { id: 'n1', employeeId: '100' }, { role: 'クルー' })`), /複数/);
});

test('一括登録は両方のデータベースへ同じ内部IDで登録する', async () => {
    const h = harness();
    h.context.file = { text: 'name\n' + Array.from({ length: 501 }, (_, i) => `店舗${i}`).join('\n') };
    await run(h, "importMasterFromCSV('stores', file)");
    const nc = h.all('nc', 'stores'); const ht = h.all('hattyuu', 'stores');
    assert.equal(nc.length, 501); assert.equal(ht.length, 501);
    assert.deepEqual(nc.map((x) => x.id).sort(), ht.map((x) => x.id).sort());
    assert.ok(nc.every((x) => x.hattyuuId === x.id));
    assert.ok(ht.every((x) => x.hattyuuId === undefined && x.createdAt === 'server-time'));
});

test('照合は表記ゆれ（カタカナ/ひらがな・全角空白）を違いとみなさない', async () => {
    const h = harness({
        nc: { employees: { n1: { lastName: 'グエン', firstName: 'フック', lastName_kana: 'グエン ティ', firstName_kana: 'フック', employeeId: '100', hourly_wage: 1143, hattyuuId: 'h1' } }, stores: {} },
        hattyuu: { employees: { h1: { lastName: 'グエン', firstName: 'フック', lastNameKana: 'ぐえん　てぃ', firstNameKana: 'ふっく', employeeId: '100', hourly_wage: '1143', nickname: '', email: '', pincode: '', retirementDate: '', store: '', role: '' } } },
    });
    const diffs = await run(h, 'findHattyuuDiffs()');
    assert.equal(diffs.mismatched.length, 0); assert.equal(diffs.missing.length, 0); assert.equal(diffs.hattyuuOnly.length, 0);
});

test('照合で見つけた違いと未登録を、ニューチェック側の内容で発注側に揃える', async () => {
    const h = harness({
        nc: {
            employees: {
                n1: { lastName: '山田', firstName: '春香', employeeId: '100', role: 'リーダー', store: '本部', hattyuuId: 'h1' },
                n2: { lastName: '新人', firstName: '太郎', employeeId: '300', role: 'トレーニー', lastName_kana: 'シンジン' },
                n3: { lastName: '旧', firstName: '登録', employeeId: '100', hattyuuSync: false },
            },
            stores: {},
        },
        hattyuu: { employees: { h1: { lastName: '山田', firstName: '春香', employeeId: '100', role: 'クルー', store: '本部', pincode: '9' }, hx: { lastName: '発注', firstName: 'のみ', employeeId: '999' } } },
    });
    await run(h, 'checkHattyuuSync()');
    assert.equal(h.confirms.length, 1);
    assert.equal(h.stores.hattyuu.get('employees/h1').role, 'リーダー');
    assert.equal(h.stores.hattyuu.get('employees/n2').lastNameKana, 'しんじん');
    assert.equal(h.stores.nc.get('employees/n2').hattyuuId, 'n2');
    assert.ok(h.stores.hattyuu.has('employees/hx'), '発注側だけの登録は消さない');
    assert.equal(h.all('hattyuu', 'employees').length, 3);
});
