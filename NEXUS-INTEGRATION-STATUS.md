# NEXUS integration status

## Current stage: integrated EnclaveAI visual pipeline

- Enclave remains the primary application and its existing files are unchanged by this package.
- The original NEXUS Studio source is retained under `tools/nexus-studio/`.
- The two browser-side NEXUS engines are extracted under `packages/nexus-engine/` with a stable public API in `src/index.ts`.
- `npm run build` in `packages/nexus-engine/` is configured to emit the browser bundle into the repository-root `nexus-engine/` folder and copy the Human face/emotion model files alongside it.
- EnclaveAI now uses the local NEXUS analysis together with an optional cloud vision pass for still images. The cloud pass runs through the dedicated EnclaveAI Worker and Groq vision; it does not use the notification/call Worker.

## Build the browser engine

From the repository root:

```bash
cd packages/nexus-engine
npm install
npm run build
cd ../..
```

Expected output includes `nexus-engine/nexus-engine.js` and `nexus-engine/models/`.

## Public API

- `initializeSubjectSearchEngine(onProgress?)`
- `analyzeSubjectImage(image, description, onProgress?)`
- `analyzeSubjectVideo(video, description, onProgress?)`
- `initializeHumanEngine()`
- `analyzeImage(imageOrCanvas)`
- `isHumanEngineReady()`

NEXUS inference runs in the browser and does not upload source images or videos. Separately, EnclaveAI can send a resized still image to its cloud vision route when the user submits an image for general analysis. Video analysis and `/volti` remain local. The cloud image route is documented in the privacy notice.

## Important

This package contains the NEXUS browser engines and the EnclaveAI integration. The NEXUS browser bundles and models must remain available at their existing paths. The dedicated EnclaveAI Worker must also be deployed with the `analyze-image` route for cloud still-image analysis to work.

## EnclaveAI local scene analysis (2026-11-30)

- Added `analyzeSceneImage(image, onProgress?)` to the public NEXUS API.
- Reuses the existing browser-local COCO-SSD detector for general object detections and CLIP zero-shot image classification for broad scene categories.
- EnclaveAI combines these local results with the existing Human Engine face/expression analysis. For general still-image understanding, a resized JPEG is additionally sent to the dedicated EnclaveAI Worker and Groq vision model; NEXUS detections are passed as supporting text context.
- CLIP scene labels are similarity-ranked hypotheses, not guaranteed captions or reliable famous-landmark identification.
- The independent EnclaveAI Worker exposes a dedicated `analyze-image` route for still images. The client sends a resized JPEG to the Worker, which forwards it to Groq's vision model; structured NEXUS results may be included as additional context.
- `/volti` remains local-only. `/analizza` and an image attachment without `/volti` use local NEXUS plus cloud image understanding. Video analysis remains local NEXUS.
- Because image analysis sends the selected still image outside the device, the privacy notice now describes this transfer. Do not describe the cloud analysis as on-device or fully offline.
