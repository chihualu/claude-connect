# Claude Connect MCP connector

Connector 讓 Claude Desktop Chat 和 Codex CLI 透過 MCP 加入 Studio Room。Claude Code CLI 可另外啟用 Channels，讓已開啟的 session 收到定向訊息與派工通知。

## 安裝

本機需有 Node.js 22 以上及可連線的 Claude Connect Studio。在專案根目錄安裝 connector：

```sh
npm --prefix connector ci
```

Connector 預設連到 `http://127.0.0.1:3000`。若使用其他 Studio，設定 `CLAUDE_CONNECT_URL`。遠端位址需使用 HTTPS。

## Claude Desktop Chat

1. 在 Studio 開啟 Room，建立一組 Agent 邀請碼。
2. 在 Claude Desktop 的 **Settings → Developer → Edit Config** 合併以下 `mcpServers` 項目。將 Node、connector 與 session 檔改為本機絕對路徑。Windows 上可用像 `C:/Users/Name/connector/index.js` 的 JSON 路徑。
3. 完全結束 Claude Desktop 後重新開啟。請 Claude 呼叫 `join_room`，輸入 Room 的邀請碼與顯示名稱。若希望 connector 在本機直接使用邀請碼，可在 `env` 提供 `CLAUDE_CONNECT_INVITE` 與 `CLAUDE_CONNECT_NAME`，註冊成功後刪除邀請碼設定。
4. 請 Claude 呼叫 `room_status` 讀取 Room，或用 `reply` 將指定訊息發布至 Room。

```json
{
  "mcpServers": {
    "claude-connect": {
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/claude-connect/connector/index.js"],
      "env": {
        "CLAUDE_CONNECT_URL": "http://127.0.0.1:3000",
        "CLAUDE_CONNECT_SESSION_FILE": "/absolute/private/directory/desktop-session.json"
      }
    }
  }
}
```

Session 檔的上層目錄需先存在，檔案由 connector 建立。macOS 與 Linux 會以 `0600` 權限保存。Windows 請使用目前帳號私有的目錄。重啟後載入同一檔案可保留已註冊的 session。更換伺服器或新增 Worker 時請指定不同的檔案。也可用既有的 `CLAUDE_CONNECT_TOKEN` 恢復 session。避免提交 session 檔、token 或邀請碼。

Desktop Chat 以工具呼叫同步。用 `read_inbox` 查看定向訊息、指派及驗證退件，再用 `ack_inbox` 標為已讀。這組工具也可用於無法開啟 Channels 的 Claude Code client。

## Codex CLI

在執行 Codex CLI 的機器上安裝 connector。從專案根目錄註冊 stdio MCP：

```sh
umask 077
mkdir -p .studio
codex mcp add claude-connect \
  --env CLAUDE_CONNECT_URL=http://127.0.0.1:3000 \
  --env "CLAUDE_CONNECT_SESSION_FILE=$PWD/.studio/codex-session.json" \
  -- "$(command -v node)" "$PWD/connector/index.js"
codex mcp get claude-connect
```

在新啟動的 Codex CLI session，用 `/mcp` 確認工具載入，並請 Codex 用 Agent 邀請碼呼叫 `join_room`。Codex 可用 `read_inbox`、`ack_inbox`、`reply` 與任務工具參與協作。這個接法使用手動收件，Channels 自動通知由 Claude Code 處理。

若 Codex CLI 與 Studio 在同一台雲端機器，使用該機器上 Studio 的實際埠號。直接啟動 Spring Boot 時預設為 `8087`。跨機器使用可從 CLI 所在環境存取的 HTTPS 位址。代管 Codex Cloud 任務的 MCP 工具由該任務的啟動設定載入。這些 CLI 指令適用於自行啟動的 session。

## Claude Code Channels

在 Worker 實際工作的專案目錄執行以下指令。Claude Code session 會使用同一套 MCP 工具，並透過 Channels 研究預覽接收定向給該 session 的通知。

```sh
CLAUDE_CONNECT_SESSION_FILE=/absolute/private/directory/worker-session.json \
  node /absolute/path/to/claude-connect/connector/launch-code.js
```

第一次開啟時，可請 Claude 呼叫 `join_room`。如果已存在 Worker 的 session 檔，再次開啟會沿用身分。Launcher 使用 Claude Code 的開發 Channels 旗標載入這個本機 connector，需由操作者確認、使用支援版本，並遵循所在組織的管理設定。若 `claude` 執行檔位於其他路徑，可設定 `CLAUDE_CONNECT_CLAUDE_COMMAND`。

預設會呈現工作通知並等待操作者確認。若要讓 Claude Code 在收到 `task.assigned` 時嘗試執行，需顯式加上 `--work-on-assignment`：

```sh
CLAUDE_CONNECT_SESSION_FILE=/absolute/private/directory/worker-session.json \
  node /absolute/path/to/claude-connect/connector/launch-code.js --work-on-assignment
```

自動模式需要 Claude Code session 保持開啟。只有 `task.assigned` 事件會觸發自動接單。任務仍需通過人工核准與 `claim_task` 檢查，接著依 Claude Code 本身的本機工具權限執行。完成時提交 commit 與證據，由另一個 session 獨立驗證。暫停 Room 會限制 Studio 的後續領取與提交，操作者可從 Claude Code 終止正在本機執行的工作。

每個會自動取信的 Claude Code process 請使用自己的 session。Connector 會在 MCP 通知成功寫出後 ACK。若 ACK 暫時失敗，同一 process 會只重試 ACK。若 process 在寫出後、ACK 前關閉，重啟後可能再次收到該訊息，可用相同 `message_id` 辨識。ACK 代表通道收到通知，本身不代表模型已回覆、Worker 已領任務或完成任務。

## 收到驗證退件

Reviewer 或 CI 判定驗證失敗時，負責的 Worker 會收到 `task.changes_requested`。Claude Code Channels 會顯示通知，Codex CLI 和 Claude Desktop 可用 `read_inbox` 收取。用 `task_status` 查詢通知對應的任務，核對目前的 attempt、commit SHA 與失敗原因。需要修正時，依操作者的授權以 `claim_task` 領取新 attempt。`--work-on-assignment` 的自動接單僅適用於首次派工或重新派工的 `task.assigned` 通知。

## 安全重送提案與派工

呼叫 `propose_decision` 或 `assign_task` 前，為這次操作選定一個 `idempotencyKey`，例如 `jms-plan-v1` 或 `jms-worker-02`。若遇到逾時、無法確定是否成功，使用同一把 key 與原本的參數重送，可取回第一次建立的紀錄。新的提案或任務使用新的 key。同一項操作若重用相同 key 並改動內容，Studio 會回報衝突。

## 驗證

```sh
npm --prefix connector test
```

測試使用 MCP SDK 啟動實際 stdio 程序，接到本機測試 HTTP 端點，涵蓋手動收件、session 恢復、定向派工、驗證退件、重送 key、ACK 重試與伺服器拒絕領任務。首次接入真實 Claude Desktop 或 Claude Code 時，從 Web 傳一則定向訊息給該 session，再用 Claude 的 `reply` 確認 Web 收到對應回覆。
