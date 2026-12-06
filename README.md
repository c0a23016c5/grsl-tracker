# React + Vite

This template provides a minimal setup to get React working in Vite with HMR and some ESLint rules.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react) uses [Babel](https://babeljs.io/) (or [oxc](https://oxc.rs) when used in [rolldown-vite](https://vite.dev/guide/rolldown)) for Fast Refresh
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react-swc) uses [SWC](https://swc.rs/) for Fast Refresh

## React Compiler

The React Compiler is not enabled on this template because of its impact on dev & build performances. To add it, see [this documentation](https://react.dev/learn/react-compiler/installation).

## Expanding the ESLint configuration

If you are developing a production application, we recommend using TypeScript with type-aware lint rules enabled. Check out the [TS template](https://github.com/vitejs/vite/tree/main/packages/create-vite/template-react-ts) for information on how to integrate TypeScript and [`typescript-eslint`](https://typescript-eslint.io) in your project.

## 乗車希望・車内位置共有の設定

### Firebase の初期設定

1. Firebase Authentication で「匿名」と「メール/パスワード」のサインイン方法を有効にします。
2. 車内端末専用のFirebase Authenticationユーザーを作成します。画面のユーザー名 `makuhari` はメール `makuhari@grsl-tracker.local` に対応します。パスワードを設定し、UIDが `firestore.rules` の管理者UID一覧と異なることを確認してください。
3. そのUIDでFirestoreに `vehicle-users/{UID}` ドキュメントを作成します。例: `{ "role": "vehicle" }`。管理者には別UIDを使い、`operator-users/{UID}` を作成します。どちらのドキュメントもFirebase Consoleから作成し、アプリからは変更できません。
4. Firebase CLI で対象プロジェクトを選択し、`firebase deploy --only firestore:rules,storage` を実行します。
5. 環境変数に対象 Firebase プロジェクトの `NEXT_PUBLIC_FIREBASE_*` 設定を登録します。

`firestore.rules` は乗車希望地点の読み取りを管理者と送信者本人に限定し、車両の最新位置だけを公開します。管理者UIDとGPS端末UIDはこのルールに登録済みです。管理者ごとに `operator-users/{UID}` ドキュメントも Firebase Console で作成してください。ルールに列挙していないコレクションは拒否されるため、既存 Firebase プロジェクトへ適用する前に確認が必要です。

Cloud Storage のルールはFirestoreとは別に設定します。`service firebase.storage` の内容をFirestoreルール欄へ貼り付けず、`storage.rules` を使ってデプロイしてください。

### 運用上の注意

- 利用者の正確な位置は「乗りたいボタン」を押したときだけ取得し、乗車希望データとして送信します。表示・車内端末の定期削除は15分で期限切れになります。
- 車内端末では `/operator/live` を開くと現在地共有が始まります。「位置共有を停止」で停止できます。「通知音を有効化」はブラウザの音声再生制限により初回のみ操作が必要です。HTTPS が必要です。端末のスリープやバックグラウンド化で GPS・音声が止まる場合があるため、運行中は車内端末の画面を起動した状態にします。
- 期限切れデータの物理削除は車内画面が接続中に30秒ごとに実行されます。端末が長時間オフラインになる場合は、Firestore TTL またはサーバー側の定期削除も構成してください。Firestore TTL の実削除時刻は15分ちょうどではありません。
- 公開運用前に Firebase App Check とサーバー側の送信レート制限を有効にしてください。クライアントの Firestore ルールだけでは匿名ユーザーの大量送信を防げません。
