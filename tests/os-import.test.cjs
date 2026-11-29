// オフィスステーションの取り込み: Excel の行からマスターとの差分を作る計算部分のテスト。
// 氏名などはすべて架空のもの。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
const pure = html.match(/\/\/ --- OS-IMPORT-PURE-BEGIN ---([\s\S]*?)\/\/ --- OS-IMPORT-PURE-END ---/)[1];
const ctx = vm.createContext({});
vm.runInContext(pure + '\nthis.api = { osText, osDate, osParseRows, osBuildPlan };', ctx);
const { osDate, osParseRows, osBuildPlan } = ctx.api;
const plain = (v) => JSON.parse(JSON.stringify(v));

const HEAD = ['', 'No.', '更新用コード', '従業員番号', '続柄', '生年月日', '姓', '名', '姓 (カナ)', '名 (カナ)',
    '住所：郵便番号', '住所：都道府県', '住所：市区郡及び町村名', '住所：丁目・番地', '住所：アパート・マンション名等',
    '電話番号', 'メールアドレス\n※パソコンやWebメールのアドレスをおすすめします。', '在留資格', '在留期間', '入社年月日',
    '勤務場所', '退職年月日', '基本給\n支給種別', '基本給\n金額 (単価)', '姓'];

function row(o) {
    return ['', 1, 'code', o.no, o.rel ?? '本人', o.birth ?? '1990/01/02', o.last, o.first, o.lastKana ?? 'ヤマダ', o.firstKana ?? 'ハナ',
        o.postal ?? '518-0000', '三重県', '伊賀市', o.street ?? '平野1-2', '', o.phone ?? '090-0000-0000', o.mail ?? '',
        o.status ?? '', o.period ?? '', o.hire ?? '2020/04/01', o.place ?? '', o.retire ?? '', o.payType ?? '時間給', o.pay ?? 1143, '家族の姓'];
}
const sheet = (...people) => [['@token', 'Ver.16'], ['', '共通項目'], HEAD, ['', '', '編集不可'], row({ no: '99-9999', last: '日本', first: '太郎' }), ...people.map(row)];

test('日付を YYYY-MM-DD にそろえる', () => {
    assert.equal(osDate('2026/11/15'), '2026-11-15');
    assert.equal(osDate('2026-1-5'), '2026-01-05');
    assert.equal(osDate(46341), '2026-11-15'); // Excel の連番
    assert.equal(osDate(''), '');
    assert.equal(osDate('未定'), '');
});

test('見本の行と扶養家族の行を除き、見出しは最初の列を使う', () => {
    const { people, error } = osParseRows(sheet(
        { no: '1001', last: '山田', first: '花', mail: 'a@example.com' },
        { no: '1001', last: '山田', first: '太', rel: '子' },
        { no: 1002, last: '佐藤', first: '実', retire: 46341, pay: '1200' }));
    assert.equal(error, '');
    assert.equal(people.length, 2);
    assert.equal(people[0].lastName, '山田'); // 末尾にある2つ目の「姓」列で上書きされない
    assert.equal(people[0].details.birthDate, '1990-01-02');
    assert.equal(people[0].details.postalCode, '518-0000');
    assert.equal(people[0].email, 'a@example.com');
    assert.equal(people[1].employeeId, '1002');
    assert.equal(people[1].retirementDate, '2026-11-15');
    assert.equal(people[1].payAmount, 1200);
});

test('別の形式のファイルは、理由を返して何も読まない', () => {
    const { people, error } = osParseRows([['名前', '住所'], ['山田', '伊賀市']]);
    assert.equal(people.length, 0);
    assert.match(error, /従業員情報（Excel形式）/);
});

test('時給は時間給の在職者だけ、退職日は食い違いを変更として出す', () => {
    const { people } = osParseRows(sheet(
        { no: '1001', last: '山田', first: '花', pay: 1200 },                       // 時給が違う
        { no: '1002', last: '佐藤', first: '実', payType: '月給', pay: 300000 },      // 月給は時給に入れない
        { no: '1003', last: '鈴木', first: '学', retire: '2026/11/15', pay: 1300 },  // 退職日が違う。退職者の時給は見ない
        { no: '1004', last: '高橋', first: '愛' }));                                  // 変わらない
    const plan = osBuildPlan({
        people,
        employees: [
            { id: 'a', employeeId: '1001', lastName: '山田', firstName: '花', hourly_wage: 1143 },
            { id: 'b', employeeId: '1002', lastName: '佐藤', firstName: '実', hourly_wage: '' },
            { id: 'c', employeeId: '1003', lastName: '鈴木', firstName: '学', hourly_wage: 1143, retirementDate: '2026-11-10' },
            { id: 'd', employeeId: '1004', lastName: '高橋', firstName: '愛', hourly_wage: 1143 },
        ],
        existingDetails: Object.fromEntries(people.map(p => [p.employeeId, p.details])),
    });
    assert.deepEqual(plain(plan.changes.map(c => [c.id, c.fields.map(f => [f.key, f.before, f.after, f.value])])), [
        ['a', [['hourly_wage', '1143円', '1200円', 1200]]],
        ['c', [['retirementDate', '2026-11-10', '2026-11-15', '2026-11-15']]],
    ]);
    assert.equal(plan.unchangedCount, 2);
    assert.equal(plan.detailWrites.length, 0);
});

test('オフィスステーションだけ退職の人は、自動では退職にせず候補に出す', () => {
    const { people } = osParseRows(sheet(
        { no: '1001', last: '山田', first: '花', retire: '2026/03/31' },
        { no: '1002', last: '佐藤', first: '実' }));
    const plan = osBuildPlan({
        people,
        employees: [
            { id: 'a', employeeId: '1001', lastName: '山田', firstName: '花', role: '外注業者' },
            { id: 'b', employeeId: '1002', lastName: '佐藤', firstName: '実', hourly_wage: 1143, retirementDate: '2026-11-10' },
        ],
    });
    assert.equal(plan.changes.length, 0);
    assert.deepEqual(plain(plan.retireCandidates), [{ id: 'a', employeeId: '1001', name: '山田 花', role: '外注業者', retirementDate: '2026-03-31' }]);
    assert.deepEqual(plain(plan.review.map(r => [r.kind, r.employeeId])), [['masterOnlyRetired', '1002']]);
});

test('マスターに番号が無い人: 退職者は作らず、同じ氏名は確認に回し、残りを追加候補にする', () => {
    const { people } = osParseRows(sheet(
        { no: '2001', last: '昔野', first: '人', retire: '2025/01/15' },           // 昔の退職者
        { no: '0001', last: '吹田', first: '太郎', payType: '月給', pay: 0 },        // 番号違いの同じ氏名
        { no: '2002', last: '新井', first: '光', place: '伊賀平野東町店' },          // 新人
        { no: '2003', last: '外山', first: '遠' },                                   // 表示しない設定
        { no: '9001', last: '載外', first: '者', rel: '配偶者' }));
    const plan = osBuildPlan({
        people,
        employees: [
            { id: 'x', employeeId: '4668040019', lastName: '吹田', firstName: '太郎' },
            { id: 'y', employeeId: '1674091', lastName: '外注', firstName: '業者', hourly_wage: 1143 }, // ファイルに無い人
            { id: 'z', employeeId: '2002', lastName: '新井', firstName: '光', archivedDuplicate: true }, // 重複の控えは相手にしない
        ],
        storeNames: ['伊賀平野東町店'],
        ignoredIds: ['2003'],
    });
    assert.equal(plan.oldRetireeCount, 1);
    assert.equal(plan.ignoredCount, 1);
    assert.deepEqual(plain(plan.review.map(r => [r.kind, r.employeeId])), [['sameName', '0001']]);
    assert.deepEqual(plain(plan.newPeople.map(n => [n.employeeId, n.name, n.store, n.hourlyWage])), [['2002', '新井 光', '伊賀平野東町店', 1143]]);
    assert.equal(plan.changes.length, 0); // ファイルに無い外注業者には触らない
    assert.equal(plan.detailWrites.length, 0); // マスターにいない人の詳しい情報は、追加を選んだときだけ書く
});

test('詳しい情報は在職者の分だけ、内容が変わった人だけ書く', () => {
    const { people } = osParseRows(sheet(
        { no: '1001', last: '山田', first: '花' },                          // 初めて入る
        { no: '1002', last: '佐藤', first: '実', street: '平野9-9' },        // 住所が変わった
        { no: '1003', last: '鈴木', first: '学' },                          // 変わらない
        { no: '1004', last: '高橋', first: '愛', retire: '2026/10/20' }));   // 退職者は入れない
    const same = people.find(p => p.employeeId === '1003').details;
    const plan = osBuildPlan({
        people,
        employees: [
            { id: 'a', employeeId: '1001', hourly_wage: 1143 }, { id: 'b', employeeId: '1002', hourly_wage: 1143 },
            { id: 'c', employeeId: '1003', hourly_wage: 1143 }, { id: 'd', employeeId: '1004', hourly_wage: 1143, retirementDate: '2026-10-20' },
        ],
        existingDetails: { '1002': { ...same }, '1003': { ...same, updatedAt: 'x', source: 'officestation' } },
    });
    assert.deepEqual(plain(plan.detailWrites.map(d => [d.employeeId, d.isNew])), [['1001', true], ['1002', false]]);
    assert.equal(plan.detailWrites[1].details.street, '平野9-9');
    assert.equal(plan.unchangedCount, 2);
});

test('在職者だけのファイルは hasRetirees が false になる', () => {
    const { people } = osParseRows(sheet({ no: '1001', last: '山田', first: '花' }));
    const plan = osBuildPlan({ people, employees: [] });
    assert.equal(plan.hasRetirees, false);
    assert.equal(plan.activeCount, 1);
});

test('メールは在職者だけ、オフィスステーションに入っていて違うときに変更として出す', () => {
    const { people } = osParseRows(sheet(
        { no: '1001', last: '山田', first: '花', mail: 'new@example.com' },              // 変わった
        { no: '1002', last: '佐藤', first: '実', mail: 'Same@Example.com' },             // 大文字小文字だけ違う
        { no: '1003', last: '鈴木', first: '学' },                                        // OS が空欄なら消さない
        { no: '1004', last: '高橋', first: '愛', mail: 'x@example.com', retire: '2026/11/01' })); // 退職者は見ない
    const plan = osBuildPlan({
        people,
        employees: [
            { id: 'a', employeeId: '1001', hourly_wage: 1143, email: 'old@softbank.jp' },
            { id: 'b', employeeId: '1002', hourly_wage: 1143, email: 'same@example.com' },
            { id: 'c', employeeId: '1003', hourly_wage: 1143, email: 'keep@example.com' },
            { id: 'd', employeeId: '1004', hourly_wage: 1143, email: 'y@example.com', retirementDate: '2026-11-01' },
        ],
    });
    assert.deepEqual(plain(plan.changes.map(c => [c.id, c.fields.map(f => [f.key, f.before, f.after])])), [
        ['a', [['email', 'old@softbank.jp', 'new@example.com']]],
    ]);
});
