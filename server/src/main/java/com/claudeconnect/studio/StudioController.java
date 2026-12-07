package com.claudeconnect.studio;

import static com.claudeconnect.studio.StudioModels.*;
import static com.claudeconnect.studio.StudioStore.error;

import java.net.URI;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import org.springframework.http.CacheControl;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;
import org.springframework.web.server.ResponseStatusException;

@RestController
@RequestMapping("/api")
class StudioController {
    private static final String AUTH = "Authorization";
    private static final String REQUEST_KEY = "Idempotency-Key";
    private static final String ROOM = "/rooms/{roomId}";
    private static final String TASK = ROOM + "/tasks/{taskId}";
    private static final Map<String, Boolean> OK = Map.of("ok", true);
    private final StudioStore store;

    StudioController(StudioStore store) {
        this.store = store;
    }

    @GetMapping("/health")
    Map<String, Boolean> health() {
        store.health();
        return OK;
    }

    @GetMapping("/me")
    ResponseEntity<Actor> me(@RequestHeader(value = AUTH, required = false) String auth) {
        return privateResponse(actor(auth));
    }

    @GetMapping("/projects")
    List<Project> projects(@RequestHeader(value = AUTH, required = false) String auth) {
        return store.projects(actor(auth));
    }

    @PostMapping("/projects")
    Project createProject(@RequestHeader(value = AUTH, required = false) String auth,
                          @RequestBody Map<String, Object> body) {
        return store.createProject(actor(auth), required(body, "name", 120), required(body, "repository", 500));
    }

    @GetMapping("/rooms")
    List<Room> rooms(@RequestHeader(value = AUTH, required = false) String auth) {
        return store.rooms(actor(auth));
    }

    @PostMapping("/rooms")
    Room createRoom(@RequestHeader(value = AUTH, required = false) String auth,
                    @RequestBody Map<String, Object> body) {
        return store.createRoom(actor(auth), required(body, "projectId", 36), required(body, "name", 120));
    }

    @GetMapping(ROOM)
    RoomSnapshot snapshot(@RequestHeader(value = AUTH, required = false) String auth, @PathVariable String roomId) {
        return store.snapshot(actor(auth), roomId);
    }

    @GetMapping(value = ROOM + "/export", produces = MediaType.APPLICATION_JSON_VALUE)
    ResponseEntity<RoomExport> exportRoom(@RequestHeader(value = AUTH, required = false) String auth,
                                         @PathVariable String roomId) {
        RoomExport history = store.exportRoom(actor(auth), roomId);
        ContentDisposition attachment = ContentDisposition.attachment()
            .filename("room-" + history.room().id() + ".json").build();
        return ResponseEntity.ok()
            .cacheControl(CacheControl.noStore())
            .header(HttpHeaders.CONTENT_DISPOSITION, attachment.toString())
            .body(history);
    }

    @PostMapping(ROOM + "/invites")
    ResponseEntity<Invite> invite(@RequestHeader(value = AUTH, required = false) String auth, @PathVariable String roomId,
                                  @RequestBody(required = false) Map<String, Object> body) {
        String kind = optional(body, "kind", 5);
        if (kind == null) {
            kind = "agent";
        }
        if (!"agent".equals(kind) && !"human".equals(kind)) {
            throw bad("kind must be agent or human");
        }
        return privateResponse(store.invite(actor(auth), roomId, kind));
    }

    @PostMapping("/sessions/join")
    ResponseEntity<Joined> join(@RequestHeader(value = AUTH, required = false) String auth,
                                 @RequestBody Map<String, Object> body) {
        Actor existing = auth == null ? null : actor(auth);
        String code = required(body, "code", 100);
        String name = existing == null ? required(body, "name", 80) : existing.displayName();
        return privateResponse(store.join(existing, code, name));
    }

    @PostMapping("/sessions/heartbeat")
    Map<String, Boolean> heartbeat(@RequestHeader(value = AUTH, required = false) String auth) {
        store.heartbeat(actor(auth));
        return OK;
    }

    @PostMapping(ROOM + "/messages")
    Message message(@RequestHeader(value = AUTH, required = false) String auth,
                    @RequestHeader(value = REQUEST_KEY, required = false) String key,
                    @PathVariable String roomId, @RequestBody Map<String, Object> body) {
        return store.message(actor(auth), roomId, required(body, "text", 20_000),
            optional(body, "targetSessionId", 36), requestKey(key));
    }

    @GetMapping("/inbox")
    Inbox inbox(@RequestHeader(value = AUTH, required = false) String auth,
                @RequestParam(defaultValue = "0") long after, @RequestParam(defaultValue = "100") int limit,
                @RequestParam(defaultValue = "false") boolean includeTaskFeedback) {
        validatePage(after, limit);
        return store.inbox(actor(auth), after, limit, includeTaskFeedback);
    }

    @PostMapping("/inbox/{messageId}/ack")
    Map<String, Boolean> acknowledge(@RequestHeader(value = AUTH, required = false) String auth,
                                     @PathVariable String messageId) {
        store.acknowledge(actor(auth), messageId);
        return OK;
    }

    @GetMapping(ROOM + "/events")
    Events events(@RequestHeader(value = AUTH, required = false) String auth, @PathVariable String roomId,
                  @RequestParam(defaultValue = "0") long after, @RequestParam(defaultValue = "100") int limit) {
        validatePage(after, limit);
        return store.events(actor(auth), roomId, after, limit);
    }

    @PostMapping(ROOM + "/leader")
    Room leader(@RequestHeader(value = AUTH, required = false) String auth, @PathVariable String roomId,
                @RequestBody Map<String, Object> body) {
        if (!body.containsKey("sessionId")) {
            throw bad("sessionId is required. Use null to remove the current Leader.");
        }
        return store.leader(actor(auth), roomId, optional(body, "sessionId", 36));
    }

    @PostMapping(ROOM + "/pause")
    Room pause(@RequestHeader(value = AUTH, required = false) String auth, @PathVariable String roomId,
               @RequestBody Map<String, Object> body) {
        if (!(body.get("paused") instanceof Boolean paused)) {
            throw bad("paused must be true or false");
        }
        return store.pause(actor(auth), roomId, paused);
    }

    @PostMapping(ROOM + "/decisions")
    Decision propose(@RequestHeader(value = AUTH, required = false) String auth, @PathVariable String roomId,
                     @RequestHeader(value = REQUEST_KEY, required = false) String key,
                     @RequestBody Map<String, Object> body) {
        return store.propose(actor(auth), roomId, required(body, "summary", 4000), required(body, "criteria", 8000),
            requestKey(key));
    }

    @PostMapping(ROOM + "/decisions/{decisionId}/approve")
    Decision approve(@RequestHeader(value = AUTH, required = false) String auth, @PathVariable String roomId,
                     @PathVariable String decisionId) {
        return store.approve(actor(auth), roomId, decisionId);
    }

    @PostMapping(ROOM + "/decisions/{decisionId}/veto")
    Decision veto(@RequestHeader(value = AUTH, required = false) String auth, @PathVariable String roomId,
                  @PathVariable String decisionId, @RequestBody(required = false) Map<String, Object> body) {
        return store.veto(actor(auth), roomId, decisionId, optional(body, "reason", 4000));
    }

    @PostMapping(ROOM + "/tasks")
    Task assign(@RequestHeader(value = AUTH, required = false) String auth, @PathVariable String roomId,
                @RequestHeader(value = REQUEST_KEY, required = false) String key,
                @RequestBody Map<String, Object> body) {
        return store.assign(actor(auth), roomId, required(body, "decisionId", 36), required(body, "title", 200),
            required(body, "description", 8000), required(body, "assigneeSessionId", 36), epoch(body, true),
            dependencies(body), requestKey(key));
    }

    @GetMapping(TASK)
    Task task(@RequestHeader(value = AUTH, required = false) String auth, @PathVariable String roomId,
              @PathVariable String taskId) {
        return store.task(actor(auth), roomId, taskId);
    }

    @GetMapping(TASK + "/attempts")
    List<AttemptHistory> attempts(@RequestHeader(value = AUTH, required = false) String auth, @PathVariable String roomId,
                                  @PathVariable String taskId) {
        return store.attempts(actor(auth), roomId, taskId);
    }

    @PostMapping(TASK + "/claim")
    Task claim(@RequestHeader(value = AUTH, required = false) String auth, @PathVariable String roomId,
               @PathVariable String taskId) {
        return store.claim(actor(auth), roomId, taskId);
    }

    @PostMapping(TASK + "/complete")
    Task complete(@RequestHeader(value = AUTH, required = false) String auth, @PathVariable String roomId,
                  @PathVariable String taskId, @RequestBody Map<String, Object> body) {
        return store.complete(actor(auth), roomId, taskId, required(body, "attemptId", 36), sha(body),
            required(body, "evidence", 12000));
    }

    @PostMapping(TASK + "/review")
    Task review(@RequestHeader(value = AUTH, required = false) String auth, @PathVariable String roomId,
                @PathVariable String taskId, @RequestBody Map<String, Object> body) {
        return store.review(actor(auth), roomId, taskId, required(body, "attemptId", 36), sha(body), outcome(body),
            required(body, "evidence", 12000), ciUrl(body));
    }

    @PostMapping(TASK + "/ci")
    Task ci(@RequestHeader(value = AUTH, required = false) String auth, @PathVariable String roomId,
            @PathVariable String taskId, @RequestBody Map<String, Object> body) {
        return store.recordCi(store.ciActor(bearer(auth)), roomId, taskId, required(body, "attemptId", 36), sha(body),
            outcome(body), required(body, "evidence", 12000), ciUrl(body));
    }

    @PostMapping(TASK + "/accept")
    Task accept(@RequestHeader(value = AUTH, required = false) String auth, @PathVariable String roomId,
                @PathVariable String taskId, @RequestBody Map<String, Object> body) {
        return store.accept(actor(auth), roomId, taskId, required(body, "attemptId", 36), epoch(body, true));
    }

    @PostMapping(TASK + "/finalize")
    Task finalizeTask(@RequestHeader(value = AUTH, required = false) String auth, @PathVariable String roomId,
                      @PathVariable String taskId, @RequestBody Map<String, Object> body) {
        return store.finalizeTask(actor(auth), roomId, taskId, required(body, "attemptId", 36));
    }

    @PostMapping(TASK + "/requeue")
    Task requeue(@RequestHeader(value = AUTH, required = false) String auth, @PathVariable String roomId,
                 @PathVariable String taskId, @RequestBody Map<String, Object> body) {
        return store.requeue(actor(auth), roomId, taskId, optional(body, "attemptId", 36), epoch(body, false),
            optional(body, "assigneeSessionId", 36));
    }

    @ExceptionHandler(ResponseStatusException.class)
    ResponseEntity<Map<String, String>> errorResponse(ResponseStatusException error) {
        return ResponseEntity.status(error.getStatusCode()).body(Map.of("error", error.getReason()));
    }

    @ExceptionHandler({HttpMessageNotReadableException.class, MethodArgumentTypeMismatchException.class})
    ResponseEntity<Map<String, String>> malformedRequest() {
        return ResponseEntity.badRequest().body(Map.of("error", "Malformed request"));
    }

    private Actor actor(String auth) {
        return store.actor(bearer(auth));
    }

    private static String bearer(String authorization) {
        if (authorization == null || !authorization.regionMatches(true, 0, "Bearer ", 0, 7)) {
            return null;
        }
        return authorization.substring(7).trim();
    }

    private static <T> ResponseEntity<T> privateResponse(T body) {
        return ResponseEntity.ok().header("Cache-Control", "no-store").body(body);
    }

    private static void validatePage(long after, int limit) {
        if (after < 0 || limit < 1 || limit > 250) {
            throw bad("after must be nonnegative and limit must be between 1 and 250");
        }
    }

    private static String requestKey(String key) {
        if (key != null && (key.isBlank() || key.length() > 100)) {
            throw bad("Idempotency-Key must contain 1 to 100 characters");
        }
        return key;
    }

    private static String required(Map<String, Object> body, String key, int max) {
        String value = optional(body, key, max);
        if (value == null) {
            throw bad(key + " is required");
        }
        return value;
    }

    private static String optional(Map<String, Object> body, String key, int max) {
        Object field = body == null ? null : body.get(key);
        if (field == null) {
            return null;
        }
        if (!(field instanceof String value) || value.isBlank() || value.length() > max || value.indexOf(0) >= 0) {
            throw bad(key + " must contain 1 to " + max + " characters");
        }
        return value.strip();
    }

    private static List<String> dependencies(Map<String, Object> body) {
        Object field = body.get("dependsOnTaskIds");
        if (field == null) {
            return List.of();
        }
        if (!(field instanceof List<?> values) || values.size() > 50) {
            throw bad("dependsOnTaskIds must contain at most 50 task IDs");
        }
        var taskIds = new LinkedHashSet<String>();
        for (Object value : values) {
            if (!(value instanceof String id) || id.isBlank() || id.length() > 36) {
                throw bad("dependsOnTaskIds must contain task IDs");
            }
            taskIds.add(id);
        }
        return List.copyOf(taskIds);
    }

    private static Long epoch(Map<String, Object> body, boolean required) {
        Object epoch = body.get("leaderEpoch");
        if (epoch == null && !required) {
            return null;
        }
        if (!(epoch instanceof Integer || epoch instanceof Long) || ((Number) epoch).longValue() < 0) {
            throw bad("leaderEpoch must be a nonnegative integer");
        }
        return ((Number) epoch).longValue();
    }

    private static String sha(Map<String, Object> body) {
        String sha = required(body, "commitSha", 64).toLowerCase(Locale.ROOT);
        if (!sha.matches("[0-9a-f]{40}|[0-9a-f]{64}")) {
            throw bad("commitSha must be a full Git commit SHA");
        }
        return sha;
    }

    private static String outcome(Map<String, Object> body) {
        String outcome = required(body, "outcome", 4);
        if (!"PASS".equals(outcome) && !"FAIL".equals(outcome)) {
            throw bad("outcome must be PASS or FAIL");
        }
        return outcome;
    }

    private static String ciUrl(Map<String, Object> body) {
        String value = optional(body, "ciUrl", 1000);
        if (value == null) {
            return null;
        }
        try {
            URI uri = URI.create(value);
            if (uri.getHost() != null && uri.getUserInfo() == null
                && ("https".equalsIgnoreCase(uri.getScheme()) || "http".equalsIgnoreCase(uri.getScheme()))) {
                return value;
            }
        } catch (IllegalArgumentException invalid) {
            throw bad("ciUrl must be a valid HTTP or HTTPS URL");
        }
        throw bad("ciUrl must be a valid HTTP or HTTPS URL");
    }

    private static ResponseStatusException bad(String reason) {
        return error(HttpStatus.BAD_REQUEST, reason);
    }
}
