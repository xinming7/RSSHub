FROM python:3.13-slim-trixie

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    TZ=Asia/Shanghai

WORKDIR /app

COPY bili_notify.py /app/bili_notify.py
COPY entrypoint.sh /app/entrypoint.sh
RUN chmod 755 /app/bili_notify.py /app/entrypoint.sh

ENTRYPOINT ["/app/entrypoint.sh"]
