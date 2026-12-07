# Agent Studio 協作架構評估

評估基準為 `77fe0fa`。目前 Server 已保存 Room、決策、任務依賴及每次交付的 commit、Review 與 CI 證據。Worker 可離線收件，Leader 交接後由 Server 核對任期。以下是建議開發順序，優先解決需要人替不同 Session 傳話或追查狀態的地方。

**實作進度**　本分支已加入提案與派工的重送去重，以及驗證失敗時的 Worker 退修通知。下列重現紀錄描述改善前的版本。跨決策依賴阻塞、Human Desk 和跨電腦接手仍在規劃中。[目前的使用方式](../README.md#協作流程)

## 三個已重現的情境

使用此分支的 Spring Boot 服務、全新 H2 記憶體資料庫及一個測試 Room，透過 HTTP 註冊 Leader、Worker、Reviewer 三個獨立 Session，觀察到下列結果。

- 同一個 Leader 使用相同任期、相同派工內容與相同 `Idempotency-Key` 發送兩次，Server 產生兩個不同的 task ID，Worker 收到兩封派工通知。
- Worker 確認收到派工、領取並提交後，獨立 Reviewer 對該次提交回報 `FAIL`。Room 記錄了 `task.changes_requested`，Worker 收件匣仍是 0 則。
- 讓決策 B 的任務依賴決策 A 的任務，再否決 A。前置任務變成 `CANCELLED`，下游仍是 `ASSIGNED`，Worker 領取時收到 HTTP 409。

這次測的是 Server 狀態與收件行為，使用測試 SHA。實際 Claude、Codex 模型回合及外部 CI 執行屬於後續整合驗收。

## 第一階段　讓派工、退修與阻塞都找得到負責人

| 情境 | 現況 | 建議與驗收 |
| --- | --- | --- |
| Leader 派工成功，收到回應前斷線 | 聊天支援重送去重，`assign_task` 和 `propose_decision` 每次呼叫都會建立新 ID。 | 讓發起端在首次送出前產生操作 ID，重試沿用相同 ID。Server 在同一交易記錄發起者、Room、操作、輸入與結果。模擬回應遺失及兩個並行請求，應只有一個任務、一則派工通知。用同一 ID 改派別人應回報衝突。 |
| Reviewer 或 CI 要求修正，Worker 已離線 | Server 將任務改為 `CHANGES_REQUESTED` 並記入 Room 事件，首次派工和退修走不同的通知路徑。 | 在狀態變更的同一交易把原因、任務、attempt、SHA 及證據連結送進負責人的收件匣。Worker 重連後可用 `read_inbox` 取回，Claude Code Channels 同步支援此類通知。重送同一結果三次只出現一則退修。重新派工後，舊通知不能讓舊 Worker 開工。 |
| 決策 A 被否決，另一個已核准決策 B 仍依賴 A 的工作 | 系統會取消 A 的任務。B 的任務只接受已 `FINALIZED` 的前置任務，因此可能長期顯示 `ASSIGNED` 且無法領取。 | 看板列出受阻的任務、被取消的前置任務與決策，通知當前 Leader。允許在原核准範圍內撤換依賴並記錄理由，檢查同 Room 和循環依賴。涉及需求變更時再送人類決策。驗收用同一個 Room 的兩份決策，否決 A 後，仍獨立於 A 的工作應能照常領取。 |

LangGraph 說明了寫入成功、收不到結果時重送可能重複產生副作用，可借用本案已有的訊息去重機制。Agent Orchestrator 會依 PR 歸屬把失敗檢查與審查意見送回 Worker，並辨認已送過的內容。Argo Workflows 將前置任務結果納入依賴判斷，本案第一版只需區分「尚在執行」和「已取消」兩種等待原因。[LangGraph 重送語意](https://github.com/langchain-ai/docs/blob/020f134e2c299cda7a57dcf0b65ccce2f5c91a8e/src/oss/langgraph/interrupts.mdx#L1365-L1376) · [Agent Orchestrator 回饋路由](https://github.com/OrchestratorInc/agent-orchestrator/blob/463b514e9b5f2c53e0abe627135cbfe517423455/frontend/src/docs/content/guides/reactions.mdx) · [Argo 任務結果與依賴](https://github.com/argoproj/argo-workflows/blob/934b35515c9125e72884c174ffc47b9eabf9ffe1/docs/enhanced-depends-logic.md)

修改入口在 Server 的 `assign`、`veto`、`checkVerification` 與 Connector 的工具和 Channels 通知處理。部署時要處理舊版 Connector 會跳過未知通知類型的情況，以免未確認的通知占滿收件頁。[Server 狀態轉移](../server/src/main/java/com/claudeconnect/studio/StudioStore.java) · [MCP 工具](../connector/tools.js) · [Channels 收件](../connector/channels.js)

## 第二階段　把 Human Desk 做成跨 Room 的「等我處理」

現在點 Human Desk 會開啟該 Room 的 Chat，交付確認在 Tasks。一個人照看多個 Room 時，需要逐一進入才知道哪裡等待決定。可分兩步交付。

1. 先聚合已有的待核准決策與待最終驗收任務。每項列出 Room、等待原因和可執行動作。列表和操作都依當下權限查詢，直接開啟對應決策或任務。
2. 新增 `ask_human`。Worker 將問題及可選方案綁到當前任務與 attempt。Human Desk 顯示問題，人類的答覆持久化並定向送回 Worker。第一版可讓該 attempt 等待期間保留執行名額，其他 Session 繼續工作。已被否決或改派的問題保留歷史並標示失效。

**驗收情境**　Room A 的 Worker 詢問「這次還要支援舊 API 嗎？」，Room B 正在等人核准交付。使用者能在同一頁回答 A、點開 B 的 commit 與驗證證據。重開 Server 和 Worker 後仍可取回 A 的答案，連點兩次只送達一筆有效答覆。只加入 A 的成員看不到 B 的標題或數量。像素角色上的待答標記、列表與 MCP 使用同一筆問題狀態。

A2A 的官方範例在需要輸入時以 `input_required` 將問題關聯至原任務和 context。可沿用此語意，透過現有 MCP 與收件匣實作。Agent Orchestrator 也保存等待人類介入的通知，點擊可回到相應 Session 或 PR。[A2A 可執行範例](https://github.com/a2aproject/a2a-samples/blob/81e5f1bec7f6e47ff3e48ad4c3d405479337e002/samples/python/agents/langgraph/app/agent_executor.py#L43-L71) · [本案 Human Desk 導覽](../web/src/StudioPanels.tsx) · [任務驗收畫面](../web/src/TaskView.tsx)

## 第三階段　讓 Leader 能跨電腦接手工作

現有 Session 有最後上線時間，Server 也能重新指派任務、拒絕過期 attempt 的提交。Worker 還在開發時，Leader 缺少可供接手者使用的進度紀錄。建議以選填欄位記錄最近進度、可存取的分支、最後已推送的 SHA 及下一步，並在 Session 顯示技能與實際收件模式。手動查收的 Codex 或 Claude Desktop，以及啟用 Channels 的 Claude Code，應在派工時就能辨識。

**驗收情境**　PC-A 推送部分修改並留下交接說明後中斷。Leader 在 Dashboard 確認接手，PC-B 在自己的 clone 取得指定 SHA，依摘要繼續。若修改只存在 PC-A，畫面標明尚無可取回的版本。Session 心跳和任務進度分別顯示，避免一次網路延遲就啟動第二個 Worker。

OpenAI Symphony 定義每個 issue 有可重用的工作目錄，並定期對照執行中工作與追蹤系統的狀態。本案由 Connector 所在電腦管理工作目錄，Server 保存交接資訊。A2A Agent Card 的技能與介面欄位則適合用來設計派工提示，權限仍由 Room 控制。[Symphony 工作目錄](https://github.com/openai/symphony/blob/be10a1b79df723d6d7612b5651c8522704dafb2e/SPEC.md#L851-L886) · [Symphony 執行狀態核對](https://github.com/openai/symphony/blob/be10a1b79df723d6d7612b5651c8522704dafb2e/SPEC.md#L819-L839) · [A2A Agent Card](https://github.com/a2aproject/A2A/blob/33e0c1a62d5d660673b98b73e6ec81ddd73e287d/specification/a2a.proto#L359-L394)

## 下一版的交付邊界

建議第一個 PR 只做派工去重及退修投遞，直接用獨立 Leader、Worker、Reviewer 三個 MCP Session 驗收。兩項都能重用現有交易、任務和 inbox，改動集中在 Server 與 Connector。下一個 PR 補跨決策依賴的阻塞處置，再推出跨 Room Human Desk。跨主機的交接需要兩份實際 clone 與可取回的 commit，適合單獨驗收。這些功能均可保留現有 Spring Boot、PostgreSQL 與 MCP 架構，模型仍由客戶端執行。
