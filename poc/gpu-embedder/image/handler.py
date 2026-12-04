"""Embeds text and/or images with Qwen3-VL-Embedding, via the vLLM server that the base image starts.

Event:
    {
        "inputs": [{"text": "..."}, {"image": "https://..."}, {"text": "...", "image": "https://..."}],
        "instruction": "Represent the user's input.",   # optional
        "dimensions": 1024                               # optional, 64-4096 (Matryoshka truncation)
    }
"""

import json
import math
import os
import time
from concurrent.futures import ThreadPoolExecutor

import requests

_MODEL = os.environ.get("SERVED_MODEL_NAME") or os.environ["MODEL_ID"]
_URL = f"http://127.0.0.1:{os.environ.get('VLLM_SERVER_PORT', '8000')}/v1/embeddings"
# The model's default prompt, from its config_sentence_transformers.json
_DEFAULT_INSTRUCTION = "Represent the user's input."
_MAX_INPUTS = 64
_MAX_DIMENSIONS = 4096


def _messages(item, instruction):
    content = []
    if item.get("image"):
        content.append({"type": "image_url", "image_url": {"url": item["image"]}})
    if item.get("text"):
        content.append({"type": "text", "text": item["text"]})
    if not content:
        raise ValueError("Each input needs a text and/or an image")
    return [
        {"role": "system", "content": [{"type": "text", "text": instruction}]},
        {"role": "user", "content": content},
    ]


def _truncate(embedding, dimensions):
    """Matryoshka truncation: keep the first dimensions, then re-normalise."""
    truncated = embedding[:dimensions]
    norm = math.sqrt(sum(x * x for x in truncated)) or 1.0
    return [x / norm for x in truncated]


def _embed(item, instruction, timeout):
    start = time.perf_counter()
    try:
        response = requests.post(
            _URL,
            json={
                "model": _MODEL,
                "messages": _messages(item, instruction),
                # Matches the model card's chat template usage
                "add_generation_prompt": True,
                "encoding_format": "float",
            },
            timeout=timeout,
        )
    except requests.ConnectionError as e:
        raise RuntimeError(f"vLLM server is not reachable at {_URL}: {e}") from e
    except requests.Timeout as e:
        raise RuntimeError("vLLM server did not answer before the invocation deadline") from e
    if not response.ok:
        raise RuntimeError(f"vLLM server returned {response.status_code}: {response.text}")
    body = response.json()
    return (
        body["data"][0]["embedding"],
        body.get("usage", {}).get("prompt_tokens", 0),
        (time.perf_counter() - start) * 1000,
    )


def handler(event, context):
    start = time.perf_counter()
    # The multi-concurrent runtime passes the payload as bytes
    if isinstance(event, (bytes, bytearray, str)):
        event = json.loads(event or "{}")

    inputs = event.get("inputs")
    if not isinstance(inputs, list) or not 0 < len(inputs) <= _MAX_INPUTS:
        raise ValueError(f"inputs must be a list of 1 to {_MAX_INPUTS} items")
    instruction = event.get("instruction") or _DEFAULT_INSTRUCTION
    dimensions = event.get("dimensions") or _MAX_DIMENSIONS
    if not isinstance(dimensions, int) or not 64 <= dimensions <= _MAX_DIMENSIONS:
        raise ValueError(f"dimensions must be an integer from 64 to {_MAX_DIMENSIONS}")

    # Leave a second to report errors before the invocation deadline
    timeout = max(0.1, context.get_remaining_time_in_millis() / 1000 - 1)
    # Sent concurrently, so vLLM can batch them
    with ThreadPoolExecutor(max_workers=len(inputs)) as pool:
        results = list(pool.map(lambda item: _embed(item, instruction, timeout), inputs))

    return {
        "model": _MODEL,
        "dimensions": dimensions,
        "embeddings": [_truncate(embedding, dimensions) for embedding, _, _ in results],
        "usage": {"promptTokens": sum(tokens for _, tokens, _ in results)},
        "timings": {
            "handlerMs": round((time.perf_counter() - start) * 1000, 1),
            "inferenceMs": [round(ms, 1) for _, _, ms in results],
        },
    }
