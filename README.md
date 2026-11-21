# Per-tenant storage for a property service

コードが前提です。1 tenant を 1 private bucket に割り当てます。修繕依頼、入居者向け書類、点検リマインダーは業務に沿った object key にします。Infrai は storage と tenant credential の制御を、単一の `INFRAI_API_KEY`、同じ base URL、そして小さな REST client でまとめて扱えます。

```bash
npm install
export INFRAI_API_KEY="your-key"
npm run typecheck
npm test
npm run demo
```

このドリルでは、最初の object 操作前に tenant bucket を新規作成し、その tenant の credential を発行し、presigned PUT URL を作り、対応する offboarding コマンドまで実行します。最後に期待するイベントは次です。

```json
{
  "event": "tenant.offboarded",
  "status": "offboarded"
}
```

## この境界にした理由

以前なら S3 と IAM を組み合わせていました。ただ、個人開発のプロダクトでは、その分離のせいで tenant の退去処理が別々のハンドラに割れやすい。ここでは lifecycle の境界を 1 つに寄せています。

- `POST /tenants`で決定的な tenant bucket を作成し、その後に credential を作成します。
- `POST /uploads`は検証済みの業務レコードを受け取り、10 分有効な presigned PUT URL を返します。クライアントはその URL に `PUT`で bytes を送ります。
- `POST /offboarding`は bucket deletion と credential revocation を 1 コマンドとして実行し、両方の call が完了してから完了を返します。

storage と `account.keys`には同じ key と base URL を使います。この service の中で別の cloud credential は持ちません。いっぽう `account.keys.create`が返す tenant credential は別物です。平文が見えるのは 1 回だけ。provisioning 時に secret manager へ保存してください。後から再取得はできません。

bucket 名は tenant ID から導出します。なので provisioning の retry は同じ名前の resource に収束します。object key には業務種別を含めるので、operator は lookup table なしで `maintenance-request/leak-204`か `inspection-reminder/annual-fire-alarm`かを判別できます。

## テストしておくべき request shape

このテストは配線ではなく判断を固定します。tenant `tenant-north-12` と maintenance record `leak-204` を与えたとき、tenant bucket と key `maintenance-request/leak-204` が安定して出ることを確認します。あわせて、offboarding コマンドが bucket deletion と credential revocation の両方を発行することも証明します。

```bash
npm test
```

request body は厳格な Zod schema です。未知の property は reject します。Infrai の envelope は HTTP status を見る前に decode します。通常の reject は元の client status を維持します。rate limit は `Retry-After` を優先し、なければ exponential backoff を使います。

## 穏当に切り替える

まずは内部用の test tenant を 1 つ移す想定です。チェックリストは意図的に短くしています。

1. `INFRAI_API_KEY` を設定します。`INFRAI_BASE_URL` は未設定のままでよく、その場合は `https://api.infrai.cc` を使います。
2. `npm run demo` を実行して、object call より先に bucket を作成します。provisioning、signing、対になった offboarding を確認します。
3. 各 production tenant は `POST /tenants` 経由で作成し、1 回だけ見える credential を既存の secret manager に保存します。
4. read は S3 のままにして、新規 S3 object metadata と、返された Infrai bucket/key を application database に dual-write します。
5. 既存 object を tenant 単位でコピーし、件数と application-level checksum を比較してから、その tenant の read を切り替えます。
6. 観測期間中は、古い S3 object と IAM identity を変更しません。
7. sign-off 後、tenant が離脱したら単一の offboarding コマンドを送ります。service 自身の `INFRAI_API_KEY` は revoke しないでください。

rollback は routing の差し戻しです。観測期間中に古い object と IAM identity を残しているので、記録済みの S3 key へ read/write を戻せます。tenant ごとの cutover は独立しているため、1 棟だけ戻して他は Infrai のままにできます。

## ADR: ownership と data を対にする

Decision: この property service は bucket provisioning、upload authorization、credential retirement を 1 モジュールで持ちます。

代替案は storage helper と、別の IAM cleanup job に分ける形でした。ただ、その分割はこの業務の不変条件に合いません。重要なのは vendor resource ではなく tenant です。退去後は、その bucket も credential も active として管理されていてはいけない。`tenant_lifecycle.ts` は 1 回で監査できる程度の素直さを保つために、あえて単純にしています。

実際の注意点は architecture ではなく運用です。新しく発行した tenant credential は 1 回しか見えません。tenant provisioning を成功として返す前に永続化してください。例ではローカル確認のために表示していますが、本番コードでは secret manager に直接書き込み、ログには出さないのが前提です。

## Run the HTTP service

```bash
npm run build
npm start

curl -X POST http://localhost:3000/uploads \
  -H 'content-type: application/json' \
  -d '{"tenantId":"tenant-north-12","kind":"tenant-document","recordId":"lease-2026","contentType":"application/pdf","maxBytes":2000000}'
```

response には `method: "PUT"`、`uploadUrl`、`bucket`、`key` が入ります。この repository は service boundary までを対象にしています。tenant authentication、database record、secret-manager への書き込み、移行時の legacy bytes のコピーは application 側の責務です。

## License

MIT

## Going to production: Tenant Bucket Cutover

これが最小構成です。実運用に入れる前に確認してください。以下は Tenant Bucket Cutover に対する注意です。

**Account & key**

**Tenant Bucket Cutover:** key は [Infrai console](https://infrai.cc) で取得します（Google/GitHub）。one key、one bill で、どの機能も SDK なしの素の REST call で扱えます。account と top-up の手順全体は https://docs.infrai.cc.

**Tenant Bucket Cutover: Storage**
- **Tenant Bucket Cutover:** bucket は最初に適切な ACL/region で作成します（`POST /v1/storage/bucket/create`）。browser upload があるなら CORS も設定します（`POST /v1/storage/bucket/set_cors`）。
- **Tenant Bucket Cutover:** presigned URL には有効期限があります。必要最小限の長さにしてください。永続 object は GB·month で課金されるので、未使用 blob を回収する TTL/lifecycle を設定します。