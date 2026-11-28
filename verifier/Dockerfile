# 2earl KYC face verifier (WP-40). linux/amd64, no internet at run time.
FROM python:3.12-slim
RUN pip install --no-cache-dir opencv-python-headless==4.12.0.88 numpy==2.2.6
WORKDIR /app
COPY models.json fetch_models.py server.py ./
RUN mkdir /models && python fetch_models.py /models
RUN useradd --system --no-create-home verifier
USER verifier
ENV MODELS=/models PYTHONUNBUFFERED=1
EXPOSE 8080
CMD ["python", "server.py"]
