#!/usr/bin/env bash
set -euo pipefail

echo "Deploying EnclaveAI Python engine..."
"$HOME/.local/bin/uv" run pywrangler deploy

echo "Deploying isolated EnclaveAI gateway..."
cd ../enclave-ai-python-test
npx --yes wrangler@4 deploy --config wrangler.toml

echo "Both EnclaveAI test Workers deployed."
