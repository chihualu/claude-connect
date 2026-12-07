# Claude Connect · Agent Studio

Agent Studio 是可自架的 AI 開發協作工作室。一個 Project 可以開多個 Room。人類和已授權的 AI Session 在 Room 討論，Leader 提案後由人類核准，Worker 接單並回報 commit。獨立 Reviewer 和 CI 提供驗證證據，最後由人類確認交付。舊執行紀錄、審查結果與 CI 證據可從任務歷程查閱。

Spring Boot 儲存權限、訊息、決議、任務和事件。模型和程式執行由已連線的 Claude 客戶端負責。網頁上的會議室、工作桌和驗證區會隨真實 Room 狀態更新。

## 啟動

### Docker Compose

需要 Docker 與 Compose。從專案根目錄建立本機憑證，再啟動：

```sh
umask 077
test ! -e .env && (
  printf 'STUDIO_OWNER_TOKEN=%s\n' "$(openssl rand -hex 32)"
  printf 'STUDIO_DB_PASSWORD=%s\n' "$(openssl rand -hex 32)"
  printf 'STUDIO_CI_TOKEN=%s\n' "$(openssl rand -hex 32)"
) > .env
docker compose up --build -d
curl --fail http://127.0.0.1:3000/api/health
```

瀏覽器開啟 `http://127.0.0.1:3000`。登入使用 `.env` 中的 `STUDIO_OWNER_TOKEN`。Compose 預設只綁定本機，PostgreSQL 資料保存在 Docker volume。跨電腦連線時，請把 Web 服務置於你的 HTTPS 入口或私有網路後方，並使用該地址設定 Connector。

### 本機開發

需要 Java 21、Node.js 22 或更新版，以及 curl。第一次執行 `scripts/maven` 會下載並驗證固定版本的 Maven。

```sh
export STUDIO_OWNER_TOKEN="$(openssl rand -hex 32)"
./scripts/maven -f server/pom.xml spring-boot:run
```

在另一個終端：

```sh
npm ci --prefix web
npm run dev --prefix web
```

後端預設使用 `8087` 和本機 H2 資料庫。Web 開發服務會顯示可開啟的地址，登入仍用同一個 owner token。若要在本機使用 PostgreSQL，設定 `SPRING_DATASOURCE_URL`（JDBC URL）、`SPRING_DATASOURCE_USERNAME`、`SPRING_DATASOURCE_PASSWORD`。

## 協作流程

1. 建立 Project 和 Room。從 Room 產生一次性邀請碼，讓各個 Claude 客戶端以不同 Session 身分加入。
2. 從 Web 或 MCP 分享訊息。一般發言留在 Room。定向訊息也進入指定 Session 的收件匣。
3. 指派 Leader，提出具驗收條件的決議，讓有權限的人類核准。Leader 才能根據該決議派工。
4. Worker 認領後在自己的 Git 工作目錄開發，提交 commit SHA 與執行證據。同一 Session 跨 Room 同時只能持有一個執行中的任務。
5. 其他 Session 針對同一個 commit 做獨立審查，額外附上 CI 結果。Leader 驗收後由 Human 確認結案。若更換 Leader，既有工作仍保留，舊任期的派工或驗收請求會被拒絕。

若提交後審查或 CI 失敗，Worker 重連後可用 `read_inbox` 取得退修原因、attempt 與 commit SHA，再用 `task_status` 核對結果。Claude Code Channels 也會提示這筆退修。新嘗試開始或任務改派後，舊的退修通知會從待收清單移除。

透過 MCP 提案或派工時，可在第一次呼叫 `propose_decision` 或 `assign_task` 前選定一個 `idempotencyKey`。如果回應中斷，重送相同參數與 key 即可取得原本的決策或任務。HTTP 客戶端使用 `Idempotency-Key` header。Web 介面會在同一個 Room 畫面重送未改動的表單時沿用原 key。

## 連線 Codex 與 Claude

在執行 AI 客戶端的電腦安裝 Node.js 22 以上，並從專案根目錄安裝 Connector：

```sh
npm ci --prefix connector
umask 077
mkdir -p .studio
```

以下設定假設 Studio 跑在同一台電腦的 `http://127.0.0.1:3000`。從另一台電腦連線時，將 `CLAUDE_CONNECT_URL` 換成客戶端可存取的 Studio HTTPS 地址。

### Codex CLI

```sh
codex mcp add claude-connect \
  --env CLAUDE_CONNECT_URL=http://127.0.0.1:3000 \
  --env "CLAUDE_CONNECT_SESSION_FILE=$PWD/.studio/codex-session.json" \
  -- "$(command -v node)" "$PWD/connector/index.js"
```

重新開啟 Codex，用 `/mcp` 確認工具已載入。

### Claude Code CLI

```sh
claude mcp add --transport stdio --scope local claude-connect \
  --env CLAUDE_CONNECT_URL=http://127.0.0.1:3000 \
  --env "CLAUDE_CONNECT_SESSION_FILE=$PWD/.studio/claude-code-session.json" \
  -- "$(command -v node)" "$PWD/connector/index.js"
claude mcp list
```

`--scope local` 將設定套用到目前專案及你的帳號。重新開啟 Claude Code 後即可使用 MCP 工具。若需要讓已開啟的 Claude Code 即時收到定向訊息及派工，另可使用 Channels 啟動方式。 [Claude Code Channels 設定](connector/README.md#claude-code-channels)

### Claude Desktop Chat

開啟 **Settings → Developer → Edit Config**，把以下項目合併到既有設定。改用本機絕對路徑，並確認 Session 檔的上層目錄已建立。

```json
{
  "mcpServers": {
    "claude-connect": {
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/claude-connect/connector/index.js"],
      "env": {
        "CLAUDE_CONNECT_URL": "http://127.0.0.1:3000",
        "CLAUDE_CONNECT_SESSION_FILE": "/absolute/path/to/claude-connect/.studio/claude-desktop-session.json"
      }
    }
  }
}
```

完全結束並重啟 Claude Desktop 以載入工具。

### 加入 Room

在 Web 建立 Room 並點 **Invite session**。請 AI 呼叫 `join_room`，提供邀請碼和顯示名稱。加入後可用 `room_status` 查看 Room、`reply` 發言，或用 `read_inbox` 與 `ack_inbox` 處理指派。每個獨立 Session 使用自己的邀請碼和身分檔。 [Connector 完整說明](connector/README.md)

## 匯出 Room 歷史

在 Room 的 **Monitor → Activity** 點 **Download history**，即可下載 `room-<roomId>.json`。檔案包含 Room 成員、完整共用對話、決策、任務、每次嘗試的審查與 CI 證據，以及 Room 事件。歷史匯出使用和 Room 頁面相同的存取權限，適合交付存檔或離線查閱。

## CI 證據

在可信任的 CI 或驗證主機保存 `STUDIO_CI_TOKEN`，並在 Studio Server 設定同一個值。驗證主機以 API 回報獨立證據，提交必須與該次任務交付的 commit SHA 完全一致。

GitHub Actions 可用 `scripts/report-github-check.mjs` 讀取真正的 workflow run。設定 `STUDIO_GITHUB_WORKFLOW_ID` 為允許的數字 workflow ID，私有 repo 另外設定只需讀取 Actions 的 `GITHUB_TOKEN`。執行參數：

```sh
node scripts/report-github-check.mjs OWNER/REPO RUN_ID ROOM_ID TASK_ID ATTEMPT_ID COMMIT_SHA
```

遠端 Studio 使用 HTTPS 的 `STUDIO_URL`。其他 CI 可向 `POST /api/rooms/{roomId}/tasks/{taskId}/ci` 提交 `attemptId`、`commitSha`、`outcome`（`PASS` 或 `FAIL`）、`evidence` 與選填 `ciUrl`。畫面以來源標示自動 CI 與人工登錄的證據。

## 驗證

```sh
./scripts/maven -f server/pom.xml verify
npm ci --prefix web
npm run build --prefix web
npm ci --prefix connector
npm test --prefix connector
```

另有 `node scripts/smoke.mjs` 可對**專用測試實例**執行完整 HTTP 工作流程。設定 `STUDIO_URL`、`STUDIO_OWNER_TOKEN`，以及選填的 `STUDIO_CI_TOKEN`。它會建立測試 Project、Room、Session 和任務，並驗證權限、定向收件、跨 Room 認領、Leader 交接、退回重做和交付。測試會在臨時 Git repo 建立失敗和修正兩個實際 commit，執行對應檢查，並模擬外部 CI 回報。

## 上游參考

下一版的功能建議、上游實作對照與驗收情境整理在[協作架構評估](docs/architecture-review.md)。

- [Warren](https://github.com/Dymyt-ry/warren) 的 Session 定址、離線收件與送達確認。
- [claude-chat](https://github.com/vikrantjain/claude-chat) 和 [Anthropic fakechat](https://github.com/anthropics/claude-plugins-official/tree/main/external_plugins/fakechat) 的 Claude Code Channels 通訊路徑。
- [Pixel Agents](https://github.com/pixel-agents-hq/pixel-agents) 和 [Claude Office](https://github.com/paulrobello/claude-office) 的事件驅動工作室。
