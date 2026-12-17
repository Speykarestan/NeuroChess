FROM python:3.11-slim-bookworm
ENV PIP_DISABLE_PIP_VERSION_CHECK=1 PIP_DEFAULT_TIMEOUT=180 PYTHONUNBUFFERED=1
RUN --mount=type=cache,target=/root/.cache/pip pip install torch==2.8.0 --index-url https://download.pytorch.org/whl/cpu
RUN --mount=type=cache,target=/root/.cache/pip pip install 'maia2 @ https://files.pythonhosted.org/packages/9c/21/6ff621782cde9a98878d87e2a989a875f5a93f5abf207ccb8fc5acde3224/maia2-0.11.0-py3-none-any.whl#sha256=939e69587026be62cd003b8cd1e6e2e66f1120390f68b9d363ce3da099c85029' onnx==1.19.1 onnxruntime==1.23.2
COPY tools/model-export/export.py /export.py
USER 10001
ENTRYPOINT ["python","/export.py"]
