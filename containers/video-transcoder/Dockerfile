# Video transcoder of the courses module (plan/spec.md §4.4): one HLS job per container run.
# Alpine 3.25 ships ffmpeg 9.1 with libx264, zscale (zimg) and tonemap; Node 22 LTS runs the
# dependency-free server.
FROM node:22-alpine3.25
RUN apk add --no-cache ffmpeg \
  && mkdir /work \
  && chown node:node /work
WORKDIR /app
COPY lib.mjs gateway.mjs server.mjs ./
# Image version, last so a bump does not rebuild the ffmpeg layer (README "Versions").
LABEL org.opencontainers.image.version="1.1.0"
USER node
EXPOSE 8080
CMD ["node", "server.mjs"]
