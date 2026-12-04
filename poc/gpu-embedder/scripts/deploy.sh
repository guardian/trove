#!/usr/bin/env bash
# Deploys the GPU embedder PoC with local (Janus) credentials. See ../README.md.
#
#   scripts/deploy.sh all        # infra, model, image, then function
#   scripts/deploy.sh infra      # model bucket and ECR repository
#   scripts/deploy.sh model      # stream the model weights from Hugging Face into the bucket (resumable)
#   scripts/deploy.sh image      # build and push the image
#   scripts/deploy.sh function   # create/update the function on the GPU capacity provider (1 GPU)
#   scripts/deploy.sh scale N    # run N GPUs; 0 deactivates the function, so no instances are billed
#   scripts/deploy.sh destroy    # delete everything
set -euo pipefail
cd "$(dirname "$0")/.."

export AWS_PROFILE="${AWS_PROFILE:-capi}"
export AWS_REGION=eu-west-1
STACK=TroveGpuEmbedderPoc-CODE

output() {
	aws cloudformation describe-stacks --stack-name "$STACK" \
		--query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue" --output text
}

latest_image_digest() {
	local repository
	repository=$(output RepositoryUri) || return 0
	aws ecr describe-images --repository-name "${repository#*/}" \
		--query 'sort_by(imageDetails, &imagePushedAt)[-1].imageDigest' --output text 2>/dev/null |
		grep '^sha256:' || true
}

# Always passes the latest image, as deploying without one would delete the function
cdk_deploy() {
	local environments=$1 digest
	digest=$(latest_image_digest)
	local context=(-c "environments=$environments")
	if [[ -n "$digest" ]]; then
		context+=(-c "imageDigest=$digest")
	fi
	npx cdk deploy "$STACK" --require-approval never "${context[@]}"
}

current_environments() {
	aws lambda get-function-scaling-config --function-name "$(output FunctionName)" \
		--qualifier '$LATEST.PUBLISHED' \
		--query 'AppliedFunctionScalingConfig.MaxExecutionEnvironments' --output text 2>/dev/null || echo 1
}

infra() {
	cdk_deploy "$(current_environments)"
}

model() {
	scripts/copy-model.sh "$(output ModelBucketName)"
}

image() {
	local repository tag
	repository=$(output RepositoryUri)
	tag="$(git rev-parse --short HEAD)-$(date +%s)"
	aws ecr get-login-password | docker login --username AWS --password-stdin "${repository%%/*}"
	# Lambda rejects image indexes, which provenance attestations would create
	docker build --platform linux/amd64 --provenance=false -t "$repository:$tag" image
	docker push "$repository:$tag"
}

destroy() {
	local repository
	repository=$(output RepositoryUri)
	aws s3 rm "s3://$(output ModelBucketName)" --recursive --only-show-errors
	aws ecr list-images --repository-name "${repository#*/}" --query 'imageIds[*]' --output json |
		node -e '
			const ids = JSON.parse(require("fs").readFileSync(0, "utf8"));
			console.log(ids.map(({ imageDigest }) => `imageDigest=${imageDigest}`).join("\n"));' |
		sort -u | xargs -r aws ecr batch-delete-image --repository-name "${repository#*/}" --output text --image-ids >/dev/null
	npx cdk destroy "$STACK" --force
}

case "${1:-}" in
infra) infra ;;
model) model ;;
image) image ;;
function) cdk_deploy 1 ;;
scale) cdk_deploy "${2:?Usage: $0 scale N}" ;;
destroy) destroy ;;
all) infra && model && image && cdk_deploy 1 ;;
*)
	sed -n '2,11p' "$0"
	exit 1
	;;
esac
