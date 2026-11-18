# Firebase とこのアプリの関係

## 編集元と公開ファイル

アプリ本体は `public/index.html` です。旧編集パス `new-check-master.jsx` は
このファイルへのシンボリックリンクなので、どちらのパスから編集しても同じ実体が更新されます。
通常ファイルのコピーへ置き換えないでください。

ローカル確認は `python3 -m http.server 8898 --directory public`、公開は
`bash deploy.sh` で行います。公開前にリンクが維持されていることをチェックします。

2026-10-23に公開用の実装へ統一し、旧ファイルだけに残っていたCSV大量取込の
分割保存を統合しました。従業員の貼り付け取込でも、有効行数を正しく数えて保存します。

## 1. 全体像

```
[ブラウザで開いたアプリ]  ←→  [Firebase プロジェクト: new-check-137f9]
                                    │
                                    ├── Authentication（匿名ログイン）
                                    └── Firestore（マスターデータの保存先）
```

- **Firebase プロジェクト**: `new-check-137f9`（コード内で固定）
- **データベース**: **Firestore**
- **認証**: 匿名認証（`signInAnonymously`）

---

## 2. Firestore のデータの場所（パス）

アプリが読み書きするデータは、すべて次のパス構造の下にあります。

```
Firestore
└── artifacts （コレクション）
    └── {データID（APP_ID）} （ドキュメント）
        └── public （サブコレクション）
            └── data （ドキュメント）
                └── 各マスター （サブコレクション）
                    ├── employees    （従業員）
                    ├── stores       （店舗）
                    ├── roles        （役職）
                    ├── fixtures     （什器）
                    ├── work_types   （作業種類）
                    ├── work_items   （作業項目）
                    ├── work_times   （作業時間）
                    ├── product_categories
                    ├── events
                    ├── skill_categories
                    ├── skill_checks
                    ├── toilet_cleaning
                    ├── handovers
                    └── haccp
```

**例**: データID が `general-master-data` のとき、従業員データのパスは  
`artifacts/general-master-data/public/data/employees` です。  
（Firebase コンソールで「artifacts → general-master-data → public → data」と表示されている場合、データID は **general-master-data** です。）

---

## 3. 「データID（App ID）」とは

- 画面上では **「初期設定」** モーダルの **「データID（App ID）」** で入力する値です。
- この値が **APP_ID** となり、上記の `artifacts/{APP_ID}/public/data/...` の **{APP_ID}** 部分になります。
- 初回や未設定のときは `localStorage` に保存されていないため、**初期設定モーダルが表示**されます。
- **データIDを間違えると、別のデータ（または空）を参照するため、何も表示されません。**

---

## 4. 何も表示されない主な理由

| 原因 | 確認・対処 |
|------|------------|
| **データIDが未設定** | 初期設定モーダルで「データID（App ID）」を入力し、「設定保存して開始」を押す。 |
| **データIDが違う** | Firestore に実際にデータがある「データID」を入力する。別アプリや Firebase コンソールで使っている ID と一致させる。 |
| **そのパスにデータがない** | `artifacts/{データID}/public/data/...` に、別アプリやコンソールからドキュメントが作成されていないと空のまま。 |
| **Firestore ルールで拒否** | Firebase コンソール → Firestore → ルールで、匿名ユーザーが `artifacts` 以下を読めるようになっているか確認する。 |

---

## 5. 確認の手順（推奨）

1. **Firebase コンソール**  
   https://console.firebase.google.com/  
   → プロジェクト **new-check-137f9** を開く。

2. **Firestore**  
   「Firestore Database」→「データ」タブで、  
   `artifacts` → その下の**ドキュメントID（これがデータID）** を確認する。

3. **アプリ側**  
   - アプリを開き、初期設定モーダルが出たら、上で確認した**データID**をそのまま入力する。  
   - すでに別の ID を入れている場合は、**正しいデータID** に変更して「設定保存して開始」を押す。

4. **まだ空の場合**  
   - このアプリは「マスター登録用」なので、  
     `artifacts/{データID}/public/data/` の各コレクションに、**別のチェックリストアプリなどでデータが作られている**前提の可能性があります。  
   - まずは店舗・役職など、どれか 1 つでも Firestore で手動でドキュメントを追加し、アプリでそのデータIDを指定して表示されるか試すとよいです。

---

## 6. まとめ

- **Firebase プロジェクト**: 固定で `new-check-137f9`。
- **データの場所**: Firestore の `artifacts/{データID}/public/data/{コレクション名}`。
- **表示される条件**:  
  「データID」が正しく、そのパスにデータがあり、かつ Firestore ルールで読み取りが許可されていること。

「何も表示されない」ときは、まず **データID** と **Firestore の artifacts 以下の構造** を上記の手順で確認してください。

---

## 発注側データベースへの同時書き込み（2026-11-15 追加）

従業員（employees）と店舗（stores）は、発注側のアプリ（日販廃棄・単品取組・デイリー発注）も
読むため、この画面で追加・編集・削除・一括登録をすると、`hattyuu-kanri-app-test` の
同じパス（`artifacts/general-master-data/public/data/...`）にも書き込みます。
Data ID が `general-master-data` のときだけ働きます。

- 内部ID は2つのデータベースで別です。ニューチェック側の各ドキュメントの `hattyuuId` に、
  発注側の相手の内部IDを記録しています。新しく追加した登録は、両方で同じ内部IDになります。
- 項目の違いは `toHattyuuData()` で吸収します（フリガナは `lastName_kana`→`lastNameKana` で
  ひらがなに、時給は数値→文字列。`supervisorIds` などニューチェック側だけの項目は送りません）。
- `hattyuuSync: false` の登録は発注側へ書きません。`archivedDuplicate: true` の登録は
  「重複削除」の対象になりません（勤務記録がぶら下がっている古い登録を残すため）。
- 発注側への保存だけ失敗した場合は画面に知らせます。「発注側と照合」ボタンで食い違いを
  一覧し、ニューチェック側の内容で発注側を揃えられます。
- テスト: `node --test tests/csv-import.test.cjs tests/hattyuu-sync.test.cjs`

## バージョン番号（2026-11-16 追加）

画面の見出しの下に「バージョン 1.2.0（2026-11-16）」のように表示する。
公開する変更を入れるたびに、`public/index.html` の `APP_VERSION` と `APP_VERSION_DATE` を上げること。
開いている画面より新しい番号が公開されていると、画面に「新しいバージョンが公開されています」と出る
（画面を開いたときと、画面に戻ってきたときに確認する）。

- 1.4.0（2026-11-18）: 「オフィスステーションから取り込む」を追加。オフィスステーションの「従業員情報（Excel形式）」を読み、確認画面で選んだ内容だけを書き込む。時給（時間給の在職者のみ）と退職日はマスターへ（発注側にも同時に入る）、住所・電話番号・生年月日・入社年月日・在留資格と期間は非公開プロジェクト `fkt-staff-private` の `employee_details/{社員番号}` へ。ファイルに載っていない人、マスターに番号が無い退職者には触らない。店舗・役職・メールなどは上書きしない。従業員の編集画面に詳しい情報を表示（表示のみ）。Excel の読み取りには同梱の `public/vendor/xlsx.mjs`（SheetJS 0.20.3）を使う。計算部分のテストは `tests/os-import.test.cjs`
- 1.3.0（2026-11-18）: Google アカウントでのログインを追加。ログインは非公開プロジェクト `fkt-staff-private` で行い、そのルールで許可されたアカウントだけが先へ進める（許可する相手は `CONV-STAFFPRIVATE/firestore.rules` で決める。この画面にはメールアドレスを書いていない）。ニューチェック側の認証設定とルールは変えていない
- 1.2.0（2026-11-16）: 退職者一覧に「編集」を追加、バージョン番号の表示を追加
- 1.1.0（2026-11-15）: 従業員と店舗を発注側データベースへ同時に書き込む、「発注側と照合」を追加
