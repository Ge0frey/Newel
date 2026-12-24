# The validator and the team's miners in one container. The website runs on Cloudflare and isn't part of it.
#
#   docker build -t newel .
#   docker run -e NEWEL_KEYS -v newel:/data newel
#
# NEWEL_KEYS holds the hotkeys, and nothing else is secret:
#   tar -C ~/.bittensor/wallets/newel -cz hotkeys coldkeypub.txt | base64 -w0
FROM python:3.12-slim
COPY --from=ghcr.io/astral-sh/uv:0.13.4 /uv /bin/
WORKDIR /app
ENV PYTHONUNBUFFERED=1 UV_COMPILE_BYTECODE=1 PATH=/app/.venv/bin:$PATH
COPY pyproject.toml uv.lock README.md LICENSE ./
RUN uv sync --frozen --no-dev --no-install-project
COPY newel newel
COPY scripts/container.sh ./
RUN uv sync --frozen --no-dev

# Set these to run another subnet. The rest is explained in .env.example.
ENV NEWEL_NETWORK=test NEWEL_NETUID=773 NEWEL_WALLET=newel NEWEL_STATE=/data \
    NEWEL_VALIDATOR_HOTKEY=5GGfVC5qh9h2RjCJbkf9PeUXNMrJ4KGDb6QEXVvT2TogQwXx
CMD ["sh", "container.sh"]
