# The AI Node in a container, for servers: it starts the models in containers of their own next to it, through the
# engine's socket. Built by compose.yml from the Linux pack: in this folder, docker compose up -d --build
FROM debian:stable-slim
COPY makework-ai makework-ai.mjs /opt/makework-ai/
COPY runtime/ /opt/makework-ai/runtime/
RUN ln -s /opt/makework-ai/makework-ai /usr/local/bin/makework-ai
ENTRYPOINT ["makework-ai"]
CMD ["start", "--lan", "--runtime", "docker"]
