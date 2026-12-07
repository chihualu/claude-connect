package com.claudeconnect.studio;

import static com.claudeconnect.studio.StudioModels.*;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeFormatterBuilder;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.HashMap;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

@Service
class StudioStore {
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final DateTimeFormatter TIMESTAMP = new DateTimeFormatterBuilder().appendInstant(9).toFormatter();
    private static final String ATTEMPT_FIELDS = """
        a.id AS attempt_id, a.session_id,
               a.claimed_at, a.completed_at, a.commit_sha AS attempt_sha, a.evidence AS attempt_evidence, a.retired_at,
               rv.attempt_id AS review_id, rv.reviewer_session_id, rv.outcome AS review_outcome,
               rv.commit_sha AS review_sha, rv.evidence AS review_evidence, rv.ci_url AS review_url,
               rv.created_at AS review_created_at,
               ci.source AS ci_source, ci.outcome AS ci_outcome, ci.commit_sha AS ci_sha,
               ci.evidence AS ci_evidence, ci.ci_url, ci.created_at AS ci_created_at
        """;
    private static final String ATTEMPT_JOINS = """
        LEFT JOIN studio_reviews rv ON rv.attempt_id = a.id
        LEFT JOIN studio_ci_checks ci ON ci.attempt_id = a.id
        """;
    private static final String ATTEMPT_HISTORY_SELECT = "SELECT a.task_id, " + ATTEMPT_FIELDS
        + " FROM studio_attempts a " + ATTEMPT_JOINS;
    private static final String TASK_SELECT = "SELECT t.*, " + ATTEMPT_FIELDS + ", " + """
               (SELECT ARRAY_AGG(d.dependency_task_id ORDER BY d.dependency_task_id)
                FROM studio_task_dependencies d WHERE d.task_id = t.id) AS depends_on_task_ids
        FROM studio_tasks t
        LEFT JOIN studio_attempts a ON a.id = t.current_attempt_id
        """ + ATTEMPT_JOINS;
    private static final String ROOM_ACCESS = """
        EXISTS (SELECT 1 FROM studio_room_members m WHERE m.room_id = r.id AND m.session_id = ?)
        """;
    private static final String INBOX_ACCESS = """
        m.target_session_id = ? AND m.acknowledged_at IS NULL AND NOT r.paused AND
        EXISTS (SELECT 1 FROM studio_room_members a WHERE a.room_id = m.room_id AND a.session_id = m.target_session_id)
        """;

    private final JdbcTemplate db;
    private final String ownerHash;
    private final String ciHash;

    StudioStore(JdbcTemplate db, @Value("${STUDIO_OWNER_TOKEN:}") String ownerToken,
                @Value("${STUDIO_CI_TOKEN:}") String ciToken) {
        this.db = db;
        ownerHash = ownerToken.isBlank() ? null : hash(ownerToken);
        ciHash = ciToken.isBlank() ? null : hash(ciToken);
    }

    Actor actor(String token) {
        if (token == null || token.isBlank()) {
            throw error(HttpStatus.UNAUTHORIZED, "A bearer token is required");
        }
        String tokenHash = hash(token);
        if (matches(ownerHash, tokenHash)) {
            return new Actor("human", null);
        }
        Session session = first("SELECT * FROM studio_sessions WHERE token_hash = ?", StudioStore::sessionRow, tokenHash);
        if (session == null) {
            throw error(HttpStatus.UNAUTHORIZED, "Invalid bearer token");
        }
        return new Actor(session.kind(), session);
    }

    Actor ciActor(String token) {
        if (token != null && matches(ciHash, hash(token))) {
            return new Actor("ci", null);
        }
        Actor actor = actor(token);
        requireOwner(actor);
        return actor;
    }

    void health() {
        db.queryForObject("SELECT 1", Integer.class);
    }

    List<Project> projects(Actor actor) {
        if (actor.owner()) {
            return db.query("SELECT * FROM studio_projects ORDER BY created_at, id", StudioStore::projectRow);
        }
        return db.query("""
            SELECT p.* FROM studio_projects p WHERE EXISTS (
                SELECT 1 FROM studio_rooms r WHERE r.project_id = p.id AND
            """ + ROOM_ACCESS + ") ORDER BY p.created_at, p.id", StudioStore::projectRow, actor.sessionId());
    }

    @Transactional
    public Project createProject(Actor actor, String name, String repository) {
        requireOwner(actor);
        Project project = new Project(id(), name, repository, now());
        db.update("INSERT INTO studio_projects(id, name, repository, created_at) VALUES (?, ?, ?, ?)",
            project.id(), name, repository, project.createdAt());
        return project;
    }

    List<Room> rooms(Actor actor) {
        if (actor.owner()) {
            return db.query("SELECT * FROM studio_rooms ORDER BY created_at, id", StudioStore::roomRow);
        }
        return db.query("SELECT r.* FROM studio_rooms r WHERE " + ROOM_ACCESS + "ORDER BY r.created_at, r.id",
            StudioStore::roomRow, actor.sessionId());
    }

    @Transactional
    public Room createRoom(Actor actor, String projectId, String name) {
        requireOwner(actor);
        lock();
        requireExists("SELECT id FROM studio_projects WHERE id = ?", "Project", projectId);
        Room room = new Room(id(), projectId, name, false, null, 0, now());
        db.update("INSERT INTO studio_rooms(id, project_id, name, created_at) VALUES (?, ?, ?, ?)",
            room.id(), projectId, name, room.createdAt());
        event(actor, room.id(), "room.created", room.id());
        return room;
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public RoomSnapshot snapshot(Actor actor, String roomId) {
        Room room = room(actor, roomId);
        List<Message> messages = db.query("""
            SELECT * FROM (SELECT * FROM studio_messages WHERE room_id = ? AND kind = 'chat.message'
            ORDER BY sequence DESC LIMIT 300) recent ORDER BY sequence
            """, StudioStore::messageRow, roomId);
        return new RoomSnapshot(room, roomSessions(roomId), messages, roomDecisions(roomId), roomTasks(roomId));
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public RoomExport exportRoom(Actor actor, String roomId) {
        Room room = room(actor, roomId);
        String exportedAt = now();
        List<Message> messages = db.query("""
            SELECT * FROM studio_messages WHERE room_id = ? AND kind = 'chat.message' ORDER BY sequence
            """, StudioStore::messageRow, roomId);
        Map<String, List<AttemptHistory>> histories = db.query(ATTEMPT_HISTORY_SELECT + """
            JOIN studio_tasks t ON t.id = a.task_id
            WHERE t.room_id = ? ORDER BY a.claimed_at DESC, a.id
            """, rows -> {
                Map<String, List<AttemptHistory>> result = new HashMap<>();
                while (rows.next()) {
                    result.computeIfAbsent(rows.getString("task_id"), id -> new ArrayList<>())
                        .add(attemptHistoryRow(rows));
                }
                return result;
            }, roomId);
        List<ExportTask> tasks = roomTasks(roomId).stream()
            .map(task -> new ExportTask(task, histories.getOrDefault(task.id(), List.of())))
            .toList();
        List<Event> history = db.query("SELECT * FROM studio_events WHERE room_id = ? ORDER BY sequence",
            StudioStore::eventRow, roomId);
        return new RoomExport(1, exportedAt, room, roomSessions(roomId), messages, roomDecisions(roomId), tasks, history);
    }

    private List<Session> roomSessions(String roomId) {
        return db.query("""
            SELECT s.* FROM studio_sessions s JOIN studio_room_members m ON s.id = m.session_id
            WHERE m.room_id = ? ORDER BY s.created_at, s.id
            """, StudioStore::sessionRow, roomId);
    }

    private List<Decision> roomDecisions(String roomId) {
        return db.query("SELECT * FROM studio_decisions WHERE room_id = ? ORDER BY created_at, id",
            StudioStore::decisionRow, roomId);
    }

    private List<Task> roomTasks(String roomId) {
        return db.query(TASK_SELECT + "WHERE t.room_id = ? ORDER BY t.created_at, t.id",
            StudioStore::taskRow, roomId);
    }

    @Transactional
    public Invite invite(Actor actor, String roomId, String kind) {
        requireOwner(actor);
        room(actor, roomId);
        String code = secret("cci_");
        String expiresAt = TIMESTAMP.format(Instant.now().plusSeconds(86400));
        db.update("INSERT INTO studio_invites(code_hash, room_id, expires_at, kind) VALUES (?, ?, ?, ?)",
            hash(code), roomId, expiresAt, kind);
        return new Invite(code, expiresAt, kind);
    }

    @Transactional
    public Joined join(Actor existing, String code, String name) {
        lock();
        String codeHash = hash(code);
        String at = now();
        var invite = first("""
            SELECT room_id, kind FROM studio_invites
            WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?
            """, (r, i) -> new String[] { r.getString("room_id"), r.getString("kind") }, codeHash, at);
        if (invite == null) {
            throw error(HttpStatus.NOT_FOUND, "Invite is invalid, expired or already used");
        }
        String roomId = invite[0];
        String kind = invite[1];
        Session session;
        String token = null;
        if (existing == null) {
            token = secret("ccs_");
            session = new Session(id(), name, kind, at, at);
            db.update("""
                INSERT INTO studio_sessions(id, name, kind, token_hash, created_at, last_seen_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """, session.id(), name, kind, hash(token), at, at);
        } else {
            session = existing.session();
            if (session == null || !kind.equals(session.kind())) {
                throw error(HttpStatus.FORBIDDEN, "Invite must match your registered session kind");
            }
            if (member(roomId, session.id())) {
                throw error(HttpStatus.CONFLICT, "This session already belongs to the room");
            }
        }
        db.update("UPDATE studio_invites SET used_at = ? WHERE code_hash = ?", at, codeHash);
        db.update("INSERT INTO studio_room_members(room_id, session_id) VALUES (?, ?)", roomId, session.id());
        event(new Actor(kind, session), roomId, "session.joined", session.id());
        return new Joined(session, roomId, token);
    }

    void heartbeat(Actor actor) {
        if (actor.session() != null) {
            db.update("UPDATE studio_sessions SET last_seen_at = ? WHERE id = ? AND last_seen_at < ?",
                now(), actor.sessionId(), TIMESTAMP.format(Instant.now().minusSeconds(15)));
        }
    }

    @Transactional
    public Message message(Actor actor, String roomId, String text, String targetSessionId, String requestKey) {
        lock();
        Room room = room(actor, roomId);
        if (!actor.human()) {
            requireRunning(room);
        }
        if (targetSessionId != null) {
            requireMember(roomId, targetSessionId);
        }
        String actorId = actor.owner() ? "owner" : actor.sessionId();
        if (requestKey != null) {
            Message earlier = first("""
                SELECT m.* FROM studio_message_requests r JOIN studio_messages m ON m.id = r.message_id
                WHERE r.room_id = ? AND r.actor_id = ? AND r.request_key = ?
                """, StudioStore::messageRow, roomId, actorId, requestKey);
            if (earlier != null) {
                if (!earlier.text().equals(text) || !Objects.equals(earlier.targetSessionId(), targetSessionId)) {
                    throw error(HttpStatus.CONFLICT, "Idempotency key was used for another message");
                }
                return earlier;
            }
        }
        String messageId = insertMessage(actor, roomId, targetSessionId, "chat.message", text, null, null, null);
        if (requestKey != null) {
            db.update("""
                INSERT INTO studio_message_requests(room_id, actor_id, request_key, message_id) VALUES (?, ?, ?, ?)
                """, roomId, actorId, requestKey, messageId);
        }
        return first("SELECT * FROM studio_messages WHERE id = ?", StudioStore::messageRow, messageId);
    }

    Inbox inbox(Actor actor, long after, int limit, boolean includeTaskFeedback) {
        requireSession(actor);
        heartbeat(actor);
        List<Message> messages = db.query("""
            SELECT m.* FROM studio_messages m JOIN studio_rooms r ON m.room_id = r.id
            WHERE m.sequence > ? AND (m.kind <> 'task.changes_requested' OR ?) AND
            """ + INBOX_ACCESS + "ORDER BY sequence LIMIT ?", StudioStore::messageRow,
            after, includeTaskFeedback, actor.sessionId(), limit);
        return new Inbox(messages, messages.isEmpty() ? after : messages.getLast().sequence());
    }

    @Transactional
    public void acknowledge(Actor actor, String messageId) {
        requireSession(actor);
        lock();
        Message message = first("SELECT * FROM studio_messages WHERE id = ? AND target_session_id = ?",
            StudioStore::messageRow, messageId, actor.sessionId());
        if (message == null) {
            throw missing("Message");
        }
        room(actor, message.roomId());
        if (message.acknowledgedAt() == null) {
            db.update("UPDATE studio_messages SET acknowledged_at = ? WHERE id = ?", now(), messageId);
            event(actor, message.roomId(), "message.acknowledged", messageId);
        }
    }

    Events events(Actor actor, String roomId, long after, int limit) {
        room(actor, roomId);
        List<Event> events = db.query("""
            SELECT * FROM studio_events WHERE room_id = ? AND sequence > ? ORDER BY sequence LIMIT ?
            """, StudioStore::eventRow, roomId, after, limit);
        return new Events(events, events.isEmpty() ? after : events.getLast().sequence());
    }

    @Transactional
    public Room leader(Actor actor, String roomId, String sessionId) {
        requireOwner(actor);
        lock();
        Room room = room(actor, roomId);
        if (sessionId != null) {
            requireAgentMember(roomId, sessionId);
        }
        if (!Objects.equals(room.leaderSessionId(), sessionId)) {
            db.update("UPDATE studio_rooms SET leader_session_id = ?, leader_epoch = leader_epoch + 1 WHERE id = ?",
                sessionId, roomId);
            event(actor, roomId, "leader.changed", sessionId);
        }
        return room(actor, roomId);
    }

    @Transactional
    public Room pause(Actor actor, String roomId, boolean paused) {
        requireOwner(actor);
        lock();
        Room room = room(actor, roomId);
        if (room.paused() != paused) {
            db.update("UPDATE studio_rooms SET paused = ? WHERE id = ?", paused, roomId);
            event(actor, roomId, paused ? "room.paused" : "room.resumed", roomId);
        }
        return room(actor, roomId);
    }

    @Transactional
    public Decision propose(Actor actor, String roomId, String summary, String criteria, String requestKey) {
        lock();
        Room room = room(actor, roomId);
        if (!actor.human()) {
            requireRunning(room);
        }
        Creation creation = reserveCreation(actor, roomId, "decision.proposed", requestKey, List.of(summary, criteria));
        String decisionId = creation.id();
        if (creation.replayed()) {
            return decision(roomId, decisionId);
        }
        db.update("""
            INSERT INTO studio_decisions(id, room_id, proposer_session_id, summary, criteria, status, created_at)
            VALUES (?, ?, ?, ?, ?, 'PROPOSED', ?)
            """, decisionId, roomId, actor.sessionId(), summary, criteria, now());
        event(actor, roomId, "decision.proposed", decisionId);
        return decision(roomId, decisionId);
    }

    @Transactional
    public Decision approve(Actor actor, String roomId, String decisionId) {
        requireOwner(actor);
        lock();
        room(actor, roomId);
        Decision decision = decision(roomId, decisionId);
        if ("APPROVED".equals(decision.status())) {
            return decision;
        }
        expect(decision.status(), "PROPOSED", "Only a proposed decision can be approved");
        db.update("UPDATE studio_decisions SET status = 'APPROVED', approved_at = ? WHERE id = ?", now(), decisionId);
        event(actor, roomId, "decision.approved", decisionId);
        return decision(roomId, decisionId);
    }

    @Transactional
    public Decision veto(Actor actor, String roomId, String decisionId, String reason) {
        requireOwner(actor);
        lock();
        room(actor, roomId);
        Decision decision = decision(roomId, decisionId);
        if ("VETOED".equals(decision.status())) {
            return decision;
        }
        List<Task> unfinished = db.query(TASK_SELECT + """
            WHERE t.decision_id = ? AND t.status <> 'FINALIZED'
            """, StudioStore::taskRow, decisionId);
        for (Task task : unfinished) {
            if (task.attempt() != null) {
                retire(task.attempt());
            }
            dismissAssignments(task.id());
            updateTask(actor, roomId, task.id(), "CANCELLED", "task.cancelled");
        }
        db.update("UPDATE studio_decisions SET status = 'VETOED', vetoed_at = ?, veto_reason = ? WHERE id = ?",
            now(), reason, decisionId);
        event(actor, roomId, "decision.vetoed", decisionId);
        return decision(roomId, decisionId);
    }

    Task task(Actor actor, String roomId, String taskId) {
        room(actor, roomId);
        return taskRecord(roomId, taskId);
    }

    @Transactional
    public Task assign(Actor actor, String roomId, String decisionId, String title, String description,
                       String assigneeSessionId, long epoch, List<String> dependencies, String requestKey) {
        lock();
        Room room = room(actor, roomId);
        requireRunning(room);
        requireLeader(actor, room, epoch);
        var fields = new ArrayList<>(List.of(decisionId, title, description, assigneeSessionId, Long.toString(epoch)));
        fields.addAll(dependencies.stream().sorted().toList());
        Creation creation = reserveCreation(actor, roomId, "task.assigned", requestKey, fields);
        String taskId = creation.id();
        if (creation.replayed()) {
            return taskRecord(roomId, taskId);
        }
        Decision decision = decision(roomId, decisionId);
        expect(decision.status(), "APPROVED", "A human must approve the decision before assignment");
        requireAgentMember(roomId, assigneeSessionId);
        for (String dependencyId : dependencies) {
            requireExists("""
                SELECT id FROM studio_tasks WHERE room_id = ? AND id = ? AND status <> 'CANCELLED'
                """, "Predecessor task", roomId, dependencyId);
        }
        db.update("""
            INSERT INTO studio_tasks(id, room_id, decision_id, assignee_session_id, title, description, status, created_at)
            VALUES (?, ?, ?, ?, ?, ?, 'ASSIGNED', ?)
            """, taskId, roomId, decisionId, assigneeSessionId, title, description, now());
        for (String dependencyId : dependencies) {
            db.update("INSERT INTO studio_task_dependencies(task_id, dependency_task_id) VALUES (?, ?)", taskId, dependencyId);
        }
        Task task = taskRecord(roomId, taskId);
        notifyIfReady(actor, roomId, task);
        event(actor, roomId, "task.assigned", taskId);
        return task;
    }

    private record Creation(String id, boolean replayed) {}

    // Call under the write lock. The reservation and its entity commit or roll back together.
    private Creation reserveCreation(Actor actor, String roomId, String operation, String key, List<String> fields) {
        if (key == null) {
            return new Creation(id(), false);
        }
        String actorId = actor.owner() ? "owner" : actor.sessionId();
        var payload = new StringBuilder();
        for (String field : fields) {
            payload.append(field.length()).append(':').append(field);
        }
        String payloadHash = hash(payload.toString());
        String previous = first("""
            SELECT entity_id, payload_hash FROM studio_creation_requests
            WHERE room_id = ? AND actor_id = ? AND operation = ? AND request_key = ?
            """, (r, i) -> {
                if (!payloadHash.equals(r.getString("payload_hash"))) {
                    throw error(HttpStatus.CONFLICT, "Idempotency key was used with a different request");
                }
                return r.getString("entity_id");
            }, roomId, actorId, operation, key);
        if (previous != null) {
            return new Creation(previous, true);
        }
        String entityId = id();
        db.update("""
            INSERT INTO studio_creation_requests(room_id, actor_id, operation, request_key, payload_hash, entity_id)
            VALUES (?, ?, ?, ?, ?, ?)
            """, roomId, actorId, operation, key, payloadHash, entityId);
        return new Creation(entityId, false);
    }

    @Transactional
    public Task claim(Actor actor, String roomId, String taskId) {
        lock();
        Room room = room(actor, roomId);
        requireRunning(room);
        Task task = taskRecord(roomId, taskId);
        if (!Objects.equals(actor.sessionId(), task.assigneeSessionId())) {
            throw error(HttpStatus.FORBIDDEN, "Only the assigned session can claim this task");
        }
        if ("IN_PROGRESS".equals(task.status())) {
            return task;
        }
        if (!"ASSIGNED".equals(task.status()) && !"CHANGES_REQUESTED".equals(task.status())) {
            throw error(HttpStatus.CONFLICT, "Task cannot be claimed in its current state");
        }
        if (!dependenciesFinalized(taskId)) {
            throw error(HttpStatus.CONFLICT, "Predecessor tasks must be finalized before claiming this task");
        }
        String active = first("SELECT attempt_id FROM studio_active_attempts WHERE session_id = ?",
            (r, i) -> r.getString(1), actor.sessionId());
        if (active != null) {
            throw error(HttpStatus.CONFLICT, "This session already has an active attempt");
        }
        if (task.attempt() != null) {
            retire(task.attempt());
        }
        String attemptId = id();
        db.update("INSERT INTO studio_attempts(id, task_id, session_id, claimed_at) VALUES (?, ?, ?, ?)",
            attemptId, taskId, actor.sessionId(), now());
        db.update("INSERT INTO studio_active_attempts(session_id, attempt_id) VALUES (?, ?)", actor.sessionId(), attemptId);
        db.update("UPDATE studio_tasks SET status = 'IN_PROGRESS', current_attempt_id = ? WHERE id = ?", attemptId, taskId);
        event(actor, roomId, "task.claimed", taskId);
        return taskRecord(roomId, taskId);
    }

    @Transactional
    public Task complete(Actor actor, String roomId, String taskId, String attemptId, String sha, String evidence) {
        lock();
        requireRunning(room(actor, roomId));
        Task task = taskRecord(roomId, taskId);
        Attempt attempt = currentAttempt(task, attemptId);
        if (!attempt.sessionId().equals(actor.sessionId())) {
            throw error(HttpStatus.FORBIDDEN, "Only the current assignee can submit the task");
        }
        if (attempt.completedAt() != null && sha.equals(attempt.commitSha()) && evidence.equals(attempt.evidence())) {
            return task;
        }
        expect(task.status(), "IN_PROGRESS", "Only an active attempt can be submitted");
        db.update("UPDATE studio_attempts SET completed_at = ?, commit_sha = ?, evidence = ? WHERE id = ?",
            now(), sha, evidence, attemptId);
        db.update("DELETE FROM studio_active_attempts WHERE attempt_id = ?", attemptId);
        updateTask(actor, roomId, taskId, "SUBMITTED", "task.submitted");
        return taskRecord(roomId, taskId);
    }

    @Transactional
    public Task review(Actor actor, String roomId, String taskId, String attemptId, String sha, String outcome,
                       String evidence, String ciUrl) {
        lock();
        requireRunning(room(actor, roomId));
        Task task = taskRecord(roomId, taskId);
        Attempt attempt = submittedAttempt(task, attemptId, sha);
        if (attempt.sessionId().equals(actor.sessionId())) {
            throw error(HttpStatus.FORBIDDEN, "An independent participant must review this submission");
        }
        Review old = task.review();
        if (old != null && Objects.equals(old.reviewerSessionId(), actor.sessionId()) && old.outcome().equals(outcome)
            && old.evidence().equals(evidence) && Objects.equals(old.ciUrl(), ciUrl)) {
            return task;
        }
        expect(task.status(), "SUBMITTED", "Only a submitted task can be reviewed");
        if (old != null) {
            throw error(HttpStatus.CONFLICT, "This attempt already has a review");
        }
        db.update("""
            INSERT INTO studio_reviews(attempt_id, reviewer_session_id, outcome, commit_sha, evidence, ci_url, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """, attemptId, actor.sessionId(), outcome, sha, evidence, ciUrl, now());
        event(actor, roomId, "task.reviewed", taskId);
        checkVerification(actor, roomId, taskId);
        return taskRecord(roomId, taskId);
    }

    @Transactional
    public Task recordCi(Actor actor, String roomId, String taskId, String attemptId, String sha, String outcome,
                         String evidence, String ciUrl) {
        lock();
        requireRunning(room(actor, roomId));
        Task task = taskRecord(roomId, taskId);
        submittedAttempt(task, attemptId, sha);
        Ci old = task.ci();
        String source = actor.owner() ? "HUMAN" : "CI";
        if (old != null && old.source().equals(source) && old.outcome().equals(outcome)
            && old.evidence().equals(evidence) && Objects.equals(old.ciUrl(), ciUrl)) {
            return task;
        }
        expect(task.status(), "SUBMITTED", "Only a submitted task can receive CI evidence");
        if (old != null) {
            throw error(HttpStatus.CONFLICT, "This attempt already has CI evidence");
        }
        db.update("""
            INSERT INTO studio_ci_checks(attempt_id, source, outcome, commit_sha, evidence, ci_url, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """, attemptId, source, outcome, sha, evidence, ciUrl, now());
        event(actor, roomId, "task.ci_recorded", taskId);
        checkVerification(actor, roomId, taskId);
        return taskRecord(roomId, taskId);
    }

    @Transactional
    public Task accept(Actor actor, String roomId, String taskId, String attemptId, long epoch) {
        lock();
        Room room = room(actor, roomId);
        requireRunning(room);
        requireLeader(actor, room, epoch);
        Task task = taskRecord(roomId, taskId);
        Attempt attempt = currentAttempt(task, attemptId);
        if (attempt.sessionId().equals(actor.sessionId())) {
            throw error(HttpStatus.FORBIDDEN, "The Leader cannot accept their own submission");
        }
        if ("ACCEPTED".equals(task.status()) || "FINALIZED".equals(task.status())) {
            return task;
        }
        expect(task.status(), "VERIFIED", "Independent review and CI evidence must both pass");
        updateTask(actor, roomId, taskId, "ACCEPTED", "task.accepted");
        return taskRecord(roomId, taskId);
    }

    @Transactional
    public Task finalizeTask(Actor actor, String roomId, String taskId, String attemptId) {
        requireOwner(actor);
        lock();
        requireRunning(room(actor, roomId));
        Task task = taskRecord(roomId, taskId);
        currentAttempt(task, attemptId);
        if ("FINALIZED".equals(task.status())) {
            return task;
        }
        expect(task.status(), "ACCEPTED", "The current Leader must accept the result before human finalization");
        updateTask(actor, roomId, taskId, "FINALIZED", "task.finalized");
        List<Task> dependents = db.query(TASK_SELECT + """
            JOIN studio_task_dependencies d ON d.task_id = t.id
            WHERE d.dependency_task_id = ? AND t.status = 'ASSIGNED'
            """, StudioStore::taskRow, taskId);
        for (Task dependent : dependents) {
            notifyIfReady(actor, roomId, dependent);
        }
        return taskRecord(roomId, taskId);
    }

    @Transactional
    public Task requeue(Actor actor, String roomId, String taskId, String attemptId, Long epoch, String assignee) {
        lock();
        Room room = room(actor, roomId);
        if (!actor.owner()) {
            requireRunning(room);
            requireLeader(actor, room, epoch);
        }
        Task task = taskRecord(roomId, taskId);
        if ("FINALIZED".equals(task.status()) || "CANCELLED".equals(task.status())) {
            throw error(HttpStatus.CONFLICT, "A finalized or cancelled task cannot be requeued");
        }
        if (!Objects.equals(task.attempt() == null ? null : task.attempt().id(), attemptId)) {
            throw error(HttpStatus.CONFLICT, "Attempt is no longer current");
        }
        if (task.attempt() != null) {
            retire(task.attempt());
        }
        String target = assignee == null ? task.assigneeSessionId() : assignee;
        requireAgentMember(roomId, target);
        db.update("""
            UPDATE studio_tasks SET status = 'ASSIGNED', current_attempt_id = NULL, assignee_session_id = ? WHERE id = ?
            """, target, taskId);
        dismissAssignments(taskId);
        Task reassigned = taskRecord(roomId, taskId);
        notifyIfReady(actor, roomId, reassigned);
        event(actor, roomId, "task.requeued", taskId);
        return reassigned;
    }

    List<AttemptHistory> attempts(Actor actor, String roomId, String taskId) {
        task(actor, roomId, taskId);
        return db.query(ATTEMPT_HISTORY_SELECT + "WHERE a.task_id = ? ORDER BY a.claimed_at DESC, a.id",
            (r, i) -> attemptHistoryRow(r), taskId);
    }

    private void notifyIfReady(Actor actor, String roomId, Task task) {
        if (dependenciesFinalized(task.id())) {
            insertMessage(actor, roomId, task.assigneeSessionId(), "task.assigned", task.title(),
                task.id(), task.decisionId(), null);
        }
    }

    private boolean dependenciesFinalized(String taskId) {
        return first("""
            SELECT t.id FROM studio_task_dependencies d JOIN studio_tasks t ON t.id = d.dependency_task_id
            WHERE d.task_id = ? AND t.status <> 'FINALIZED' LIMIT 1
            """, (r, i) -> r.getString(1), taskId) == null;
    }

    private void dismissAssignments(String taskId) {
        db.update("""
            UPDATE studio_messages SET acknowledged_at = ?
            WHERE task_id = ? AND kind = 'task.assigned' AND acknowledged_at IS NULL
            """, now(), taskId);
    }

    private void checkVerification(Actor actor, String roomId, String taskId) {
        Task task = taskRecord(roomId, taskId);
        Review review = task.review();
        Ci ci = task.ci();
        boolean reviewFailed = review != null && "FAIL".equals(review.outcome());
        if (reviewFailed || (ci != null && "FAIL".equals(ci.outcome()))) {
            updateTask(actor, roomId, taskId, "CHANGES_REQUESTED", "task.changes_requested");
            String feedback = reviewFailed ? "Independent review failed: " + review.evidence() : "CI failed: " + ci.evidence();
            String url = reviewFailed ? review.ciUrl() : ci.ciUrl();
            if (url != null) {
                feedback += "\n" + url;
            }
            insertMessage(actor, roomId, task.assigneeSessionId(), "task.changes_requested", feedback,
                taskId, task.decisionId(), task.attempt());
        } else if (review != null && ci != null) {
            updateTask(actor, roomId, taskId, "VERIFIED", "task.verified");
        }
    }

    private void retire(Attempt attempt) {
        db.update("UPDATE studio_attempts SET retired_at = ? WHERE id = ?", now(), attempt.id());
        db.update("DELETE FROM studio_active_attempts WHERE attempt_id = ?", attempt.id());
        db.update("UPDATE studio_messages SET acknowledged_at = ? WHERE attempt_id = ? AND acknowledged_at IS NULL",
            now(), attempt.id());
    }

    private void updateTask(Actor actor, String roomId, String taskId, String status, String eventType) {
        db.update("UPDATE studio_tasks SET status = ? WHERE id = ?", status, taskId);
        event(actor, roomId, eventType, taskId);
    }

    private String insertMessage(Actor actor, String roomId, String targetSessionId, String kind, String text,
                                 String taskId, String decisionId, Attempt attempt) {
        String messageId = id();
        db.update("""
            INSERT INTO studio_messages(id, room_id, sender_session_id, sender_name, target_session_id, kind, text,
                                        task_id, decision_id, created_at, attempt_id, commit_sha)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """, messageId, roomId, actor.sessionId(), actor.displayName(), targetSessionId, kind, text, taskId,
                decisionId, now(), attempt == null ? null : attempt.id(), attempt == null ? null : attempt.commitSha());
        event(actor, roomId, "message.created", messageId);
        return messageId;
    }

    private Room room(Actor actor, String roomId) {
        Room room = first("SELECT * FROM studio_rooms WHERE id = ?", StudioStore::roomRow, roomId);
        if (room == null || (!actor.owner() && !actor.kind().equals("ci") && !member(roomId, actor.sessionId()))) {
            throw missing("Room");
        }
        return room;
    }

    private Decision decision(String roomId, String decisionId) {
        Decision decision = first("SELECT * FROM studio_decisions WHERE id = ? AND room_id = ?",
            StudioStore::decisionRow, decisionId, roomId);
        if (decision == null) {
            throw missing("Decision");
        }
        return decision;
    }

    private Task taskRecord(String roomId, String taskId) {
        Task task = first(TASK_SELECT + "WHERE t.id = ? AND t.room_id = ?", StudioStore::taskRow, taskId, roomId);
        if (task == null) {
            throw missing("Task");
        }
        return task;
    }

    private void event(Actor actor, String roomId, String type, String entityId) {
        db.update("""
            INSERT INTO studio_events(room_id, type, entity_id, actor_session_id, actor_kind, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """, roomId, type, entityId, actor.sessionId(), actor.kind(), now());
    }

    private boolean member(String roomId, String sessionId) {
        return first("SELECT session_id FROM studio_room_members WHERE room_id = ? AND session_id = ?",
            (r, i) -> r.getString(1), roomId, sessionId) != null;
    }

    private void requireMember(String roomId, String sessionId) {
        if (!member(roomId, sessionId)) {
            throw missing("Room session");
        }
    }

    private void requireAgentMember(String roomId, String sessionId) {
        requireExists("""
            SELECT s.id FROM studio_sessions s JOIN studio_room_members m ON m.session_id = s.id
            WHERE m.room_id = ? AND s.id = ? AND s.kind = 'agent'
            """, "Room agent session", roomId, sessionId);
    }

    private void requireExists(String query, String name, Object... args) {
        if (first(query, (r, i) -> r.getString(1), args) == null) {
            throw missing(name);
        }
    }

    private <T> T first(String sql, RowMapper<T> mapper, Object... args) {
        List<T> rows = db.query(sql, mapper, args);
        return rows.isEmpty() ? null : rows.getFirst();
    }

    // Serializes state changes across database connections and keeps event ordering aligned with commits.
    private void lock() {
        db.queryForObject("SELECT id FROM studio_write_lock WHERE id = 1 FOR UPDATE", Integer.class);
    }

    private static void requireOwner(Actor actor) {
        if (!actor.owner()) {
            throw error(HttpStatus.FORBIDDEN, "This action requires the room owner");
        }
    }

    private static void requireSession(Actor actor) {
        if (actor.session() == null) {
            throw error(HttpStatus.FORBIDDEN, "This action requires a registered session");
        }
    }

    private static void requireRunning(Room room) {
        if (room.paused()) {
            throw error(HttpStatus.CONFLICT, "The room is paused");
        }
    }

    private static void requireLeader(Actor actor, Room room, Long epoch) {
        if (actor.sessionId() == null || !actor.sessionId().equals(room.leaderSessionId())) {
            throw error(HttpStatus.FORBIDDEN, "This action requires the current Leader");
        }
        if (epoch == null || epoch != room.leaderEpoch()) {
            throw error(HttpStatus.CONFLICT, "Leader epoch is no longer current");
        }
    }

    private static Attempt currentAttempt(Task task, String attemptId) {
        if (task.attempt() == null || !task.attempt().id().equals(attemptId) || task.attempt().retiredAt() != null) {
            throw error(HttpStatus.CONFLICT, "Attempt is no longer current");
        }
        return task.attempt();
    }

    private static Attempt submittedAttempt(Task task, String attemptId, String sha) {
        Attempt attempt = currentAttempt(task, attemptId);
        if (!sha.equals(attempt.commitSha())) {
            throw error(HttpStatus.CONFLICT, "Commit does not match the current submission");
        }
        return attempt;
    }

    private static void expect(String actual, String expected, String reason) {
        if (!actual.equals(expected)) {
            throw error(HttpStatus.CONFLICT, reason);
        }
    }

    private static ResponseStatusException missing(String kind) {
        return error(HttpStatus.NOT_FOUND, kind + " not found");
    }

    static ResponseStatusException error(HttpStatus status, String reason) {
        return new ResponseStatusException(status, reason);
    }

    private static String id() {
        return UUID.randomUUID().toString();
    }

    private static String now() {
        return TIMESTAMP.format(Instant.now());
    }

    private static String secret(String prefix) {
        byte[] bytes = new byte[32];
        RANDOM.nextBytes(bytes);
        return prefix + Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
    }

    private static String hash(String value) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    private static boolean matches(String expected, String actual) {
        return expected != null && MessageDigest.isEqual(expected.getBytes(StandardCharsets.US_ASCII),
            actual.getBytes(StandardCharsets.US_ASCII));
    }

    private static Project projectRow(ResultSet r, int i) throws SQLException {
        return new Project(r.getString("id"), r.getString("name"), r.getString("repository"), r.getString("created_at"));
    }

    private static Session sessionRow(ResultSet r, int i) throws SQLException {
        return new Session(r.getString("id"), r.getString("name"), r.getString("kind"), r.getString("created_at"),
            r.getString("last_seen_at"));
    }

    private static Room roomRow(ResultSet r, int i) throws SQLException {
        return new Room(r.getString("id"), r.getString("project_id"), r.getString("name"), r.getBoolean("paused"),
            r.getString("leader_session_id"), r.getLong("leader_epoch"), r.getString("created_at"));
    }

    private static Message messageRow(ResultSet r, int i) throws SQLException {
        return new Message(r.getLong("sequence"), r.getString("id"), r.getString("room_id"), r.getString("sender_session_id"),
            r.getString("sender_name"), r.getString("target_session_id"), r.getString("kind"), r.getString("text"),
            r.getString("task_id"), r.getString("decision_id"), r.getString("created_at"), r.getString("acknowledged_at"),
            r.getString("attempt_id"), r.getString("commit_sha"));
    }

    private static Decision decisionRow(ResultSet r, int i) throws SQLException {
        return new Decision(r.getString("id"), r.getString("proposer_session_id"), r.getString("summary"),
            r.getString("criteria"), r.getString("status"), r.getString("created_at"), r.getString("approved_at"),
            r.getString("vetoed_at"), r.getString("veto_reason"));
    }

    private static Event eventRow(ResultSet r, int i) throws SQLException {
        return new Event(r.getLong("sequence"), r.getString("room_id"), r.getString("type"),
            r.getString("entity_id"), r.getString("actor_session_id"), r.getString("actor_kind"),
            r.getString("created_at"));
    }

    private static AttemptHistory attemptHistoryRow(ResultSet r) throws SQLException {
        Attempt attempt = r.getString("attempt_id") == null ? null : new Attempt(r.getString("attempt_id"),
            r.getString("session_id"), r.getString("claimed_at"), r.getString("completed_at"), r.getString("attempt_sha"),
            r.getString("attempt_evidence"), r.getString("retired_at"));
        Review review = r.getString("review_id") == null ? null : new Review(r.getString("reviewer_session_id"),
            r.getString("review_outcome"), r.getString("review_sha"), r.getString("review_evidence"),
            r.getString("review_url"), r.getString("review_created_at"));
        Ci ci = r.getString("ci_source") == null ? null : new Ci(r.getString("ci_source"), r.getString("ci_outcome"),
            r.getString("ci_sha"), r.getString("ci_evidence"), r.getString("ci_url"), r.getString("ci_created_at"));
        return new AttemptHistory(attempt, review, ci);
    }

    private static Task taskRow(ResultSet r, int i) throws SQLException {
        AttemptHistory history = attemptHistoryRow(r);
        var dependencies = r.getArray("depends_on_task_ids");
        List<String> dependencyIds = dependencies == null ? List.of()
            : Arrays.stream((Object[]) dependencies.getArray()).map(Object::toString).toList();
        return new Task(r.getString("id"), r.getString("decision_id"), r.getString("title"), r.getString("description"),
            r.getString("assignee_session_id"), r.getString("status"), r.getString("created_at"), dependencyIds,
            history.attempt(), history.review(), history.ci());
    }
}
