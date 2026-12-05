# NOBORI Highlight Studio の作業方針

- このフォルダが専用プロジェクト。親フォルダ・別のNOBORI配信ツールを変更しない。
- 初回セットアップ後も、作業ごとに変更内容・確認結果をユーザーへ報告し、今回の本番公開の明示的な許可を受けてからデプロイする。
- GitHubへPushしても本番を自動更新しない。Push・PRはテストのみ。
- 本番D1マイグレーション、公開Workflowの実行、Cloudflareへの直接デプロイは、今回の本番公開の許可を受けるまで実行しない。
- 本番公開はmainの確認済みコミットを対象にし、workflow_dispatchのdeploy=trueを使う。過去の許可を次回の公開に流用しない。
- GitHub Pagesは有効化しない。サーバー処理とサイトの公開先はCloudflare Workers Static Assets。
- GitHubリポジトリのURLとアクセス権は専用リポジトリ作成後に確認する。既存リポジトリへの接続を新しいリポジトリの権限と混同しない。
- 秘密情報はGitHub、配布ZIP、フロントエンド、チャットへ出さない。
- 完了報告はローカル・模擬APIの確認と、実サービス・OBS実機の確認を区別する。

## 専用リポジトリ

- 対象URL： https://github.com/Ba6list/Highlight_Editer
- 公開URL（2026-10-20の変更先）： https://nobori-highlight-studio.nbrhg.workers.dev （ユーザーの管理画面でアカウントSubdomainを確認済み）。共通パスワード・管理者PINのローカル設定は確認済み。2026-10-19にユーザーの明示許可を受け、8項目の本番Secrets登録を完了。
- Cloudflareのアカウント作成はユーザーが完了。D1はnobori-highlightとして作成され、ユーザー提供のDatabase IDを設定済み。Cloudflareにキーチェーン保護のOAuth接続済み。D1のID・名前とR2 nobori-highlight-media（Standard、空）を実際に確認済み。2026-10-19に初回公開完了。今後の更新公開は改めてユーザーの許可を得る。

- Google Cloudプロジェクトは nobori-highlight-studio。Drive API有効、OAuthクライアント作成、2TB契約の保存先アカウントをテストユーザー登録、drive.fileスコープ登録をユーザー画面で確認済み。Google・Twitchの接続情報はローカル.dev.varsへ保存・形式確認済み。秘密情報を出力しない。実OAuth接続は未確認。
- 2026-10-19: GitHub ActionsのCLOUDFLARE_API_TOKENは登録済み画面を確認。CLOUDFLARE_ACCOUNT_IDもユーザーから登録完了の報告あり（値・実権限の本番動作は未確認）。公開予定URL設定後のビルドと40件のテスト成功。その後ユーザー「どうぞ」で初回公開を明示許可。

- 初回公開コミット b4f5d8552c6b1749cc6de8b551b634759291c9cc。GitHub Actions run 39209676581（workflow_dispatch、deploy=true）でcheckとdeploy成功。D1本番マイグレーション成功、Worker・静的ファイル公開済み。公開トップとJS/CSSがHTTP 200、未ログインの/api/session・/api/stateが401、Chromeでログイン画面の表示を確認。共通パスワードは保存された照合値しか保持しないため、ユーザーによる実ログインと外部OAuth認可待ち。

- 2026-10-20: ユーザーがCloudflare account subdomainをnbrhgに変更済み（画面確認）。変更直後にはTLSハンドシェイク失敗が発生し、その後ユーザーから反映待ちが解消しアクセスできたとの報告あり。ローカルAPP_ORIGINは新URLへ更新。ユーザー「おk」で今回の本番反映を許可。GitHub Actions run 39353379590でコミット7253654da4486c4585b3aa1379fef2cce589721dを公開し、check・deployとも成功。本番APP_ORIGINは新URLへ反映済み。Twitchの新リダイレクトURIを画面で確認済み、Google側もユーザーから変更・保存完了の報告あり。2026-10-19の画面では両サービス接続済みを確認済み。実動画・OBSテストはユーザー希望で後日。

- 2026-10-20公開後の確認: 新URLトップ・JS/CSSは200、未認証の/api/session・/api/stateは401。/api/loginへパスワードを含まない空JSONを送信し、新Originは入力検証の400、不正Originは403（認証処理・セッション作成なし）。新URLのOrigin設定が本番で有効であることを確認。TwitchのSecret再発行はユーザーが後で行う予定。秘密値は記録しない。

- 2026-10-20: ユーザー希望でChrome拡張NOBORI Clipを実装。extension/にMV3、worker/extension.tsに一度限りのコード引換と限定Bearer API、migrations/0002_extension.sql追加。Web側の保存処理はworker/capture.tsへ共通化。ローカル57件成功。Chrome実機と実Twitch保存は未検証。今回ユーザー「とりあえず本番反映お願いするでok??」で公開を許可。コミット28bc3b0024949a8ff9423ebf3cde953855cd2736をActions run39359336850から公開し、0002_extension.sql適用・check・deploy成功。ユーザーが後日に延期した実動画・OBSテストを勝手に開始しない。

- 拡張対応の本番確認: 新JS/CSSとトップは200、未認証の拡張API・コード発行は401。Chromeでシステム設定の拡張接続パネル表示を確認。接続コードは発行していない。拡張インストール・実Twitch保存・OBSは未実施。ローカルWranglerからのD1読取クエリは7403権限エラーになったため、追加マイグレーション成功はGitHubのdeployログで確認（バージョン0bdb05c6-931d-4076-b6df-760d64e2de63）。

- 2026-10-21: Webサイト内からの拡張ダウンロードを追加。ExtensionPanelのZIPボタン・折りたたみ導入手順、prebuildでのZIP生成、public/downloadsへのコピー、添付ヘッダーを追加。配布物は明示した7ファイルのみ。public/downloads/*.zipはGit管理外で毎ビルド生成し、distへ含める。ビルドとZIP一致・秘密情報非混入を確認。ユーザー「ok」で今回の公開を許可。コミット9c2a9db1fd1836b42f9e89d83768c33aa9d44701をActions run39527026166（workflow_dispatch、deploy=true）から公開し、check・deploy成功。公開ZIPはHTTP 200、application/zip・添付ヘッダーを確認し、7ファイルすべてローカル配布物と内容一致、ZIP整合性正常。トップ・JSも200でダウンロードリンク反映済み。DBの変更なし。拡張のChrome実機・実動画・OBSテストは引き続き後日。次回公開には新たな許可が必要。

- 2026-10-26: ユーザー希望でOBS操作パネルを実装。/highlight/control（共通ログイン）で保存済み再生リストを読み込み・待機・再生・停止・先頭から操作する。プレーヤーは自動再生をやめ、再読み込み時の既存指示・古い指示を無視する。OBSブラウザソースのシャットダウンとシーン有効時の更新は両方オフへ変更。シーン切り替えは手動。0003_obs_control.sqlを追加し、選択したスナップショットの動画・PNGを独立して保護する。ビルド・自動テスト64件と、ローカル模擬API＋合成動画でのブラウザ操作確認が成功。本番への反映許可は未取得。実サービス・OBS実機テストは引き続き未実施。

- 2026-11-07: ユーザーから配信中の「Twitchの動画URLを検証できません」報告とOBS操作パネルの本番反映許可あり。既存の失敗クリップについて本番D1を読み取り、公式Get Clips Download APIの応答がHTTPSのd1ndex63qxojbr.cloudfront.netであることを確認。署名付きURL・OAuth秘密値は記録しない。CloudFront全般ではなく、この確認済み配信先だけを追加許可し、転送先も毎回検証する修正を同梱予定。新規クリップ作成やOBSのシーン・再生操作はしない。

- 2026-11-07公開完了: ログイン完了報告後、mainコミットa64fd5d10af8a12940bef9010cb85335b6ebde59をworkflow_dispatch/deploy=trueのActions run42377633189から公開。check・deploy成功、0003_obs_control.sql適用済み。Worker version9594fbb2-7597-46a7-8d9e-0bf874a478bd。トップ・操作パネル・JSが200、未認証の操作・プレーヤーAPIは401。ログイン済みChromeでOBS操作パネル表示を確認し、再生・シーン操作はしていない。既存失敗クリップは確認時に削除済みで、auditのclip:delete成功記録あり。新規クリップ作成・削除の取り消しは行わない。次回公開は再度許可を得る。

- 2026-11-07: 保存に約45秒かかるとの報告後、ユーザー「改善して」で進行処理を改善。保存画面限定ポーリングをApp全体の約3秒間隔へ変更し、受付直後はサーバーでも2秒間隔・最大4回の限定継続を追加。取り込み専用claimで再試行時刻と素材状態を守る。ビルド・自動テスト83件成功。今回の改善版の本番公開許可は未取得。Drive保存先の質問には、フォルダ名NOBORI Highlight Studio、日付_タイトル_クリップID.mp4を案内。Test_01は本番D1でR2保存済み・Drive未転送、転送レコード0件と確認済み。Driveへ勝手に転送しない。

- 2026-11-07改善版公開完了: ユーザー「どうぞ」で今回の公開を承認。mainのf99fe8356d4ef2a4c95f28c8f8755ad4049b075fをActions run42380514135（workflow_dispatch/deploy=true）から公開。83件のテストとdeploy成功、追加マイグレーションなし。Worker version a9b9b195-a4a0-46ba-8929-c04d7d82f6e1。公開トップ・JSが200、JSが確認済みローカルビルドとバイト一致。未認証state・processは401。実サービスでの所要時間短縮はまだ測定していない。新規クリップやDrive転送は実行していない。次回の公開は新たに許可を得る。

- 2026-11-10: PNG未表示の相談。ユーザー回答は「アップロードだけしていた」で、各クリップのframeIdを未選択だった。アップロード→編集画面で各クリップのPNG選択→保存→OBS停止・読み込み直しの手順を案内。CSSでは編集プレビューとOBS出力のvideoをz-index:0、PNGを10、確認用操作UIを20に明示し、親のisolationも追加した。ビルド・83件の既存テスト成功。今回のCSS変更はローカル準備のみで、本番公開許可は未取得。本番D1の直接読取は7403権限エラーで実設定を検証できなかった。OBSや再生リストの本番操作はしていない。

- 2026-11-11: ユーザー「デフォルトでONにしといてほしい」でPNG初期選択を追加。クリップから編集を作成する経路・再生リストへ追加する経路をclipToItemに共通化し、frames先頭（最新登録PNG）をframeIdに固定する。PNGなしならnull。既存の編集を開くだけでは変更せず、「最新PNGをすべてに適用」で任意に一括変更。フレームなしの明示選択も残す。前回のz-index明示修正と同梱。86件成功、ローカル実Editor＋模擬API・合成PNGで自動ON・一括適用・OFF・画像前面を確認済み。今回の本番公開は未承認。DB変更なし。本番OBS・既存リストは操作していない。

- 2026-11-28: クリップ間の暗転報告への修正を準備。OBSは先読み済みスロットを不要に再シークせず、切り替え時の最終映像をCanvasに保持して次の動画のフレーム提示まで表示。PNGも保持し、停止・通信断・終了で保持画面を消す。編集プレビューにも同じ保持表示を追加。本番は未反映で、今回の公開許可が必要。実OBS検証は未実施。
- 同修正の確認: 最新ソースのtsc --noEmit成功。Nodeで保持描画・フレーム提示待ち・キャンセルの実行確認成功、git diff --check正常。全体ビルドとVitestはnode_modules内の読取待ちが数分続き完了しないため中断。全体テスト成功とは扱わない。src/video-transition.tsとtests/video-transition.test.tsを追加。公開前にはビルド・全体テストとブラウザ／実OBSでの確認が残る。
- 2026-11-28: ユーザー「Go」で暗転対策と準備済みPNG初期選択を含む今回の本番公開を承認。mainへe87300ba8a1075aae0f45491e7f09f00ec481923をPush。Actions run46156080352でビルド・82件＋拡張8件（計90件）のテスト成功をログ確認。本番公開用ChromeはGitHubログアウト状態のため、ログイン画面を開いてユーザーの認証待ち。公開許可は取得済み、ログイン後にmainのworkflow_dispatch/deploy=trueを実行する。公開はまだ実行していない。
- 2026-11-28公開完了: ログイン完了報告後、e87300ba8a1075aae0f45491e7f09f00ec481923をActions run46156302592（workflow_dispatch/deploy=true）から公開。check・deploy成功、追加マイグレーションなし。Worker version88624742-06b5-4f03-81ee-d83a6f179d1c。実OBSの再生・シーン・既存動画は操作していない。次回の公開には新たな許可が必要。
- 2026-11-28: 暗転対策後もつなぎ目が止まるとの報告で、編集プレビューとOBSをContinuousPlaybackへ共通化する修正を準備。安定した2スロットで次の素材の開始位置へのseek・先頭0.75秒のbuffer・無音デコーダー準備を先行し、切り替えはRAFで判定する。非表示videoのrequestVideoFrameCallback待ちをやめる。編集変更時はプレビュー停止、停止ボタンも追加。今回の本番公開は未承認。実OBS操作は行わない。
- 連続再生修正の検証: tsc成功。純粋な動画準備テスト6件成功。Chrome上の合成WebM9本（各0.8秒、非ゼロ開始位置）で8回の切り替えを完了、表示要素の空白サンプル0。区間間隔は概ね0.8秒。同じ動画を交互のtrimで複数周ループでき、停止後は両videoがpause・非表示になることを確認。実動画・OBS実機・音声同期は未検証。テスト用画像artifacts/continuous-playback-preview.png。本番公開はまだ承認されていない。
- 同修正はmainコミットe9697cf2d35902c241585850c3df7c7f5dcab272へPush済み。Actions run46157445269のcheck成功、deployはスキップ（自動公開なし）。今回の公開許可待ち。
- 2026-11-29: ユーザー「ok」で連続再生版e9697cf2d35902c241585850c3df7c7f5dcab272の今回の本番公開を承認。GitHub Actionsのworkflow_dispatch/deploy=trueから公開する。
- 2026-11-29公開完了: e9697cf2d35902c241585850c3df7c7f5dcab272をActions run46159413620（workflow_dispatch/deploy=true）から公開。check・deploy成功、追加マイグレーションなし。Worker version83c6beef-7924-4386-a787-f2f1c32063e9。実OBSの再生・シーンや保存済み再生リストは操作していない。次回の公開には新しい許可が必要。
- 2026-12-05: ユーザーが「完成動画としてDrive保存」「使った元動画は転送せず基本6日で削除」「手動アーカイブで未保存の使用先がある場合は指定の警告、使用先削除後は制限なし」を指定。0004、完成動画作成キュー、GitHub OIDC限定レンダラー、MP4結合・PNG反映、R2一時保存とDrive保存確認後の元クリップ削除を実装中。複数リスト・最新版・実上映を確認してから削除する。公開許可は未取得。自動削除の挙動が変わるため、既存の期限超過素材も対象になる点を説明して今回の公開承認を得る。ブラウザ・本番動画の操作はしない。新ワークフローは本番が対応済みになるまで公開ステータス確認だけで終了する。
