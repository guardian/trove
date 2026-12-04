#!/usr/bin/env bash
# Streams the model weights from Hugging Face into S3, so the ~16 GB never touch local disk.
# Resumable: files already in S3 at the right size are skipped. Needs bash, curl, node and the AWS CLI,
# so it also runs in AWS CloudShell, which is much faster than going via a laptop:
#
#   curl -fsSL https://raw.githubusercontent.com/guardian/trove/<branch>/poc/gpu-embedder/scripts/copy-model.sh |
#     bash -s -- <model bucket>
#
# Set HF_TOKEN to avoid Hugging Face rate limits.
set -euo pipefail

bucket=${1:?Usage: $0 <model bucket>}
HF_MODEL=Qwen/Qwen3-VL-Embedding-8B
HF_REVISION=2c4565515e0f265c6511776e7193b22c0968ddc7
# Must match MODEL_PREFIX in cdk/stack.ts
MODEL_PREFIX=models/Qwen3-VL-Embedding-8B/

# ${auth[@]+...} because bash 3.2 (macOS) treats an empty array as unbound under set -u
auth=()
if [[ -n "${HF_TOKEN:-}" ]]; then
	auth=(-H "Authorization: Bearer $HF_TOKEN")
fi

# Partial uploads from an interrupted run are invisible but still billed for storage
aws s3api list-multipart-uploads --bucket "$bucket" --prefix "$MODEL_PREFIX" \
	--query 'Uploads[].[Key,UploadId]' --output text |
	while read -r key id; do
		if [[ "$key" != "None" ]]; then
			echo "Aborting incomplete upload of $key"
			aws s3api abort-multipart-upload --bucket "$bucket" --key "$key" --upload-id "$id"
		fi
	done

existing=$(aws s3api list-objects-v2 --bucket "$bucket" --prefix "$MODEL_PREFIX" \
	--query 'Contents[].[Key,Size]' --output text)

curl -fsSL ${auth[@]+"${auth[@]}"} "https://huggingface.co/api/models/$HF_MODEL/tree/$HF_REVISION?recursive=true" |
	node -e '
		const files = JSON.parse(require("fs").readFileSync(0, "utf8"));
		for (const { type, path, size } of files) {
			// Only what vLLM needs: the weights, configs, tokenizer and processors
			if (type === "file" && !/^(README\.md|\.gitattributes|scripts\/)/.test(path)) {
				console.log(`${size} ${path}`);
			}
		}' |
	while read -r size path; do
		if grep -qxF "$MODEL_PREFIX$path"$'\t'"$size" <<<"$existing"; then
			echo "Skipping $path (already copied)"
			continue
		fi
		echo "Copying $path ($((size / 1024 / 1024)) MiB)"
		# The pipe slows curl to the upload speed, so its progress meter (with speed and time left) roughly tracks the upload
		curl -fSL ${auth[@]+"${auth[@]}"} "https://huggingface.co/$HF_MODEL/resolve/$HF_REVISION/$path" |
			aws s3 cp - "s3://$bucket/$MODEL_PREFIX$path" --expected-size "$size" --only-show-errors
	done

echo "Model copied to s3://$bucket/$MODEL_PREFIX"
