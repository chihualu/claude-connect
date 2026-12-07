package com.claudeconnect.studio;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonUnwrapped;
import java.util.List;

final class StudioModels {
    private StudioModels() {}

    record Actor(String kind, Session session) {
        String sessionId() {
            return session == null ? null : session.id();
        }

        String displayName() {
            if (session != null) return session.name();
            return kind.equals("ci") ? "CI" : "Human";
        }

        boolean owner() {
            return kind.equals("human") && session == null;
        }

        boolean human() {
            return kind.equals("human");
        }
    }

    record Project(String id, String name, String repository, String createdAt) {}
    record Session(String id, String name, String kind, String createdAt, String lastSeenAt) {}
    record Room(String id, String projectId, String name, boolean paused, String leaderSessionId, long leaderEpoch,
                String createdAt) {}
    record Invite(String code, String expiresAt, String kind) {}
    record Joined(Session session, String roomId, String token) {}
    record Message(long sequence, String id, String roomId, String senderSessionId, String senderName,
                   String targetSessionId, String kind, String text, String taskId, String decisionId,
                   String createdAt, String acknowledgedAt,
                   @JsonInclude(JsonInclude.Include.NON_NULL) String attemptId,
                   @JsonInclude(JsonInclude.Include.NON_NULL) String commitSha) {}
    record Inbox(List<Message> messages, long nextCursor) {}
    record Decision(String id, String proposerSessionId, String summary, String criteria, String status,
                    String createdAt, String approvedAt, String vetoedAt, String vetoReason) {}
    record Attempt(String id, String sessionId, String claimedAt, String completedAt, String commitSha,
                   String evidence, String retiredAt) {}
    record Review(String reviewerSessionId, String outcome, String commitSha, String evidence, String ciUrl,
                  String createdAt) {}
    record Ci(String source, String outcome, String commitSha, String evidence, String ciUrl, String createdAt) {}
    record AttemptHistory(Attempt attempt, Review review, Ci ci) {}
    record Task(String id, String decisionId, String title, String description, String assigneeSessionId,
                String status, String createdAt, List<String> dependsOnTaskIds, Attempt attempt, Review review, Ci ci) {}
    record Event(long sequence, String roomId, String type, String entityId, String actorSessionId, String actorKind,
                 String createdAt) {}
    record Events(List<Event> events, long nextCursor) {}
    record RoomSnapshot(Room room, List<Session> sessions, List<Message> messages, List<Decision> decisions,
                        List<Task> tasks) {}
    record ExportTask(@JsonUnwrapped Task task, List<AttemptHistory> attemptHistory) {}
    record RoomExport(int schemaVersion, String exportedAt, Room room, List<Session> sessions, List<Message> messages,
                      List<Decision> decisions, List<ExportTask> tasks, List<Event> events) {}
}
