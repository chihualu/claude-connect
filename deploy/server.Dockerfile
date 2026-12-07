FROM maven:3.9.12-eclipse-temurin-21 AS build
WORKDIR /source
COPY server/ .
RUN mvn --batch-mode package -DskipTests && \
    find target -maxdepth 1 -name '*.jar' -print -quit | xargs -I '{}' cp '{}' /studio.jar

FROM eclipse-temurin:21-jre
WORKDIR /app
COPY --from=build /studio.jar .
USER 10001
EXPOSE 8087
ENTRYPOINT ["java", "-jar", "/app/studio.jar"]
