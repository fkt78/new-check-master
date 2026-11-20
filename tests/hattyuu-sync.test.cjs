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

// --- 店舗の住所・電話番号・インボイスの登録番号（1.5.0） ---

test('店舗の登録番号は発注側へ送らない（送るのは店舗名・住所・電話番号だけ）', () => {
    const h = harness();
    const out = run(h, `toHattyuuData('stores', { name: '駅南店', address: '伊賀市1-1', phone: '0595-00-0000', invoiceRegistrationNumber: 'T1234567890123' })`);
    assert.deepEqual({ ...out }, { name: '駅南店', address: '伊賀市1-1', phone: '0595-00-0000' });
});

test('登録番号は全角・空白・ハイフンを直し、T＋数字13桁だけを通す', () => {
    const h = harness();
    assert.equal(run(h, `normalizeInvoiceNumber('ｔ５８１０-２７４６ ７１７１９')`), 'T5810274671719');
    assert.equal(run(h, `isValidInvoiceNumber('T5810274671719')`), true);
    assert.equal(run(h, `isValidInvoiceNumber('')`), true);
    assert.equal(run(h, `isValidInvoiceNumber('5810274671719')`), false);
    assert.equal(run(h, `isValidInvoiceNumber('T581027467171')`), false);
    assert.equal(run(h, `isValidInvoiceNumber('T58102746717199')`), false);
});

test('店舗の編集は変えた項目だけを保存対象にする', () => {
    const h = harness();
    const item = `{ id: 's1', name: '駅南店', address: '伊賀市1-1', phone: '0595-00-0000', hattyuuId: 'h1' }`;
    assert.deepEqual(JSON.parse(run(h, `JSON.stringify(buildStoreEditPayload(${item}, { name: '駅南店', address: '伊賀市1-1', phone: '0595-00-0000', invoiceRegistrationNumber: '' }))`)), { payload: {} });
    assert.deepEqual(JSON.parse(run(h, `JSON.stringify(buildStoreEditPayload(${item}, { name: '駅南店', address: '伊賀市1-1', phone: '0595-00-0000', invoiceRegistrationNumber: ' t5810274671719 ' }))`)), { payload: { invoiceRegistrationNumber: 'T5810274671719' } });
    assert.deepEqual(JSON.parse(run(h, `JSON.stringify(buildStoreEditPayload(${item}, { name: '駅南店', address: '伊賀市2-2', phone: '0595-00-0000', invoiceRegistrationNumber: '' }))`)), { payload: { address: '伊賀市2-2' } });
    assert.match(JSON.parse(run(h, `JSON.stringify(buildStoreEditPayload(${item}, { name: '駅南店', address: '', phone: '', invoiceRegistrationNumber: 'T123' }))`)).error, /数字13桁/);
    assert.match(JSON.parse(run(h, `JSON.stringify(buildStoreEditPayload(${item}, { name: ' ', address: '', phone: '', invoiceRegistrationNumber: '' }))`)).error, /店舗名/);
});

test('住所が無い店舗の名前だけを直しても、住所・電話番号を空で上書きしない', () => {
    const h = harness();
    const out = JSON.parse(run(h, `JSON.stringify(buildStoreEditPayload({ id: 's2', name: '本部', hattyuuId: 'h2' }, { name: '本部（新）', address: '', phone: '', invoiceRegistrationNumber: '' }))`));
    assert.deepEqual(out, { payload: { name: '本部（新）' } });
});

test('店舗の住所を直すと発注側の住所だけが変わり、登録番号だけの変更では発注側は変わらない', async () => {
    const h = harness({
        nc: { stores: { s1: { name: '駅南店', address: '伊賀市1-1', phone: '0595-00-0000', hattyuuId: 'h1' } } },
        hattyuu: { stores: { h1: { name: '駅南店', address: '伊賀市1-1', phone: '0595-00-0000', extra: '発注側だけの項目' } } },
    });
    const item = `{ id: 's1', name: '駅南店', address: '伊賀市1-1', phone: '0595-00-0000', hattyuuId: 'h1' }`;
    await run(h, `hattyuuUpdate('stores', ${item}, buildStoreEditPayload(${item}, { name: '駅南店', address: '伊賀市2-2', phone: '0595-00-0000', invoiceRegistrationNumber: 'T5810274671719' }).payload)`);
    assert.deepEqual(h.all('hattyuu', 'stores'), [{ id: 'h1', name: '駅南店', address: '伊賀市2-2', phone: '0595-00-0000', extra: '発注側だけの項目' }]);
    const onlyNumber = run(h, `Object.keys(toHattyuuData('stores', buildStoreEditPayload(${item}, { name: '駅南店', address: '伊賀市1-1', phone: '0595-00-0000', invoiceRegistrationNumber: 'T5810274671719' }).payload)).length`);
    assert.equal(onlyNumber, 0);
});

// 編集画面（openEditModal）を、覚えのある要素だけを持つ簡易 DOM の上で実際に動かす
function withEditModal(h) {
    const elements = {};
    const el = (id) => (elements[id] ??= {
        id, innerHTML: '', value: '', textContent: '', disabled: false,
        classList: { add() {}, remove() {} },
        querySelector: () => ({ classList: { add() {}, remove() {} } }),
        querySelectorAll: () => [], addEventListener() {},
    });
    const form = { values: {}, querySelector: () => null, querySelectorAll: () => [] };
    elements['dynamic-edit-form'] = form;
    h.context.document = {
        getElementById: el,
        querySelectorAll: () => [],
        addEventListener() {},
        createElement: () => {
            let text = '';
            return { set textContent(v) { text = String(v); }, get innerHTML() { return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); } };
        },
    };
    h.context.FormData = class { constructor(f) { this.f = f; } forEach(fn) { Object.entries(this.f.values).forEach(([k, v]) => fn(v, k)); } };
    return { elements, form, save: () => elements['save-edit-btn'].onclick() };
}

test('店舗の編集画面に住所・電話番号・登録番号の欄が出て、今の値が入っている', async () => {
    const h = harness({ nc: { stores: { s1: { name: '駅南店', address: '伊賀市1-1', phone: '0595-00-0000', hattyuuId: 'h1' } } } });
    const ui = withEditModal(h);
    run(h, `masterCache = { stores: [{ id: 's1', name: '駅南店', address: '伊賀市1-1', phone: '0595-00-0000', hattyuuId: 'h1' }] };`);
    await run(h, `openEditModal('stores', 's1')`);
    const html = ui.elements['edit-modal-content'].innerHTML;
    assert.match(html, /name="name" value="駅南店"/);
    assert.match(html, /住所[\s\S]*name="address" value="伊賀市1-1"/);
    assert.match(html, /電話番号[\s\S]*name="phone" value="0595-00-0000"/);
    assert.match(html, /インボイスの登録番号[\s\S]*name="invoiceRegistrationNumber" value=""/);
    assert.match(html, /type="text" name="invoiceRegistrationNumber"/);
});

test('店舗の編集画面から登録番号を保存すると、ニューチェック側にだけ入る', async () => {
    const store = { name: '駅南店', address: '伊賀市1-1', phone: '0595-00-0000', hattyuuId: 'h1' };
    const h = harness({ nc: { stores: { s1: { ...store } } }, hattyuu: { stores: { h1: { name: '駅南店', address: '伊賀市1-1', phone: '0595-00-0000' } } } });
    const ui = withEditModal(h);
    run(h, `masterCache = { stores: [${JSON.stringify({ id: 's1', ...store })}] };`);
    await run(h, `openEditModal('stores', 's1')`);
    ui.form.values = { name: '駅南店', address: '伊賀市1-1', phone: '0595-00-0000', invoiceRegistrationNumber: 'Ｔ5810274671719' };
    await ui.save();
    assert.deepEqual(h.all('nc', 'stores'), [{ id: 's1', ...store, invoiceRegistrationNumber: 'T5810274671719' }]);
    assert.deepEqual(h.all('hattyuu', 'stores'), [{ id: 'h1', name: '駅南店', address: '伊賀市1-1', phone: '0595-00-0000' }]);
    assert.deepEqual(h.alerts, []);
});

test('店舗の編集画面から住所を直すと両方に入り、誤った登録番号は保存しない', async () => {
    const store = { name: '駅南店', address: '伊賀市1-1', phone: '0595-00-0000', hattyuuId: 'h1' };
    const h = harness({ nc: { stores: { s1: { ...store } } }, hattyuu: { stores: { h1: { name: '駅南店', address: '伊賀市1-1', phone: '0595-00-0000' } } } });
    const ui = withEditModal(h);
    run(h, `masterCache = { stores: [${JSON.stringify({ id: 's1', ...store })}] };`);
    await run(h, `openEditModal('stores', 's1')`);
    ui.form.values = { name: '駅南店', address: '伊賀市2-2', phone: '0595-00-0000', invoiceRegistrationNumber: 'T12345' };
    await ui.save();
    assert.equal(h.alerts.length, 1);
    assert.match(h.alerts[0], /数字13桁/);
    assert.deepEqual(h.all('nc', 'stores'), [{ id: 's1', ...store }]);
    ui.form.values = { name: '駅南店', address: '伊賀市2-2', phone: '0595-00-0000', invoiceRegistrationNumber: '' };
    await ui.save();
    assert.deepEqual(h.all('nc', 'stores'), [{ id: 's1', ...store, address: '伊賀市2-2' }]);
    assert.deepEqual(h.all('hattyuu', 'stores'), [{ id: 'h1', name: '駅南店', address: '伊賀市2-2', phone: '0595-00-0000' }]);
});

test('取引業者の編集画面から登録番号を保存できる（誤った形は止める）', async () => {
    const h = harness({ nc: { genkin_vendors: { v1: { id: 'v1', name: '稲田農園' } } } });
    const ui = withEditModal(h);
    run(h, `collections.genkin_vendors = collection(db, 'genkin_vendors'); masterCache = { genkin_vendors: [{ id: 'v1', name: '稲田農園' }] };`);
    await run(h, `openEditModal('genkin_vendors', 'v1')`);
    assert.match(ui.elements['edit-modal-content'].innerHTML, /name="invoiceRegistrationNumber"/);
    ui.form.values = { name: '稲田農園', phone: '', address: '', invoiceRegistrationNumber: '5810183033234', note: '' };
    await ui.save();
    assert.equal(h.alerts.length, 1);
    ui.form.values = { name: '稲田農園', phone: '', address: '', invoiceRegistrationNumber: 't5810183033234', note: '' };
    await ui.save();
    assert.deepEqual(h.all('nc', 'genkin_vendors'), [{ id: 'v1', name: '稲田農園', invoiceRegistrationNumber: 'T5810183033234' }]);
});
