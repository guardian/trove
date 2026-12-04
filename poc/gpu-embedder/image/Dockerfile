# The base image's engine extension starts the vLLM server during init, configured by the function's environment
FROM public.ecr.aws/lambda/deep-learning-containers/vllm:cuda-v1.0.16

COPY handler.py /var/task/
CMD ["handler.handler"]
